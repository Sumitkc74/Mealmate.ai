# Expanded AI evaluation — live run (Dec 26, 2026)

Run by the project owner locally (`--live --confirm-quota`, 48 cases,
temperature 0, key from local `ai-service/.env`). Headline as printed:
**24/48 passed, median latency 3674.42 ms** [typical call time
including network]. **That headline is not a valid model score** —
three of the four categories were broken by harness bugs, found by
inspecting the scorer and prompts after the run:

| Kind | Printed | Interpretable? |
| --- | ---: | --- |
| chat_grounding | 12/12 | Yes — retrieved list and instruction were in the prompt; every case named a retrieved dish with no dietary/allergen term violation. |
| meal_plan | 0/12 | No — prompt was a bare "N-day meal plan" with no required `Day N Breakfast:` format the scorer demands, and the 600-token cap truncates 5–7 day plans. |
| recipe_generation | 0/12 | No — the allowed-ingredient list the scorer enforces was never given to the model, so any normal ingredient outside it counted as "invented". |
| pantry_photo | 12/12, precision 0.0, recall 0.0 | No — prompts contained no photo or description, so expected items were unknowable; precision/recall 0.0 [no listed item was expected / no expected item was found] yet cases "passed" because pass meant only "no hallucinated items" and an empty/refusal answer lists none. |

Fixes applied after the run (harness only, no new quota spent):
pantry cases now carry a synthetic text `photo_description` and pass
requires precision and recall ≥ 0.75 [at least three quarters of
listed items expected, and of expected items found]; meal-plan and
recipe prompts now state the exact format and allowed-ingredient
list; token cap raised (meal plans 1600, others 900); dietary
negations ("no peanuts") no longer count as violations. Regression
tests cover the empty-pantry pass bug.

A re-run with the fixed harness is required before quoting any
meal-plan, recipe-generation, or pantry-photo number. The valid
live results remain: chat grounding 12/12 here, and the Dec 24
8-scenario groundedness 1.0 [every named dish was retrieved].
Per-case raw rows from this run are on the owner's machine; only
this summary is committed.
