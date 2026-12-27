# Expanded AI evaluation — live run (Dec 26, 2026, fixed harness)

Run by the project owner locally (`--live --confirm-quota`, 48 cases,
temperature 0, 5 s pacing, key from local `ai-service/.env`):
**33/48 passed, median latency 806.8 ms** [typical call time
including network; pacing sleep is between calls, not in the timing].

| Kind | Passed | Reading |
| --- | ---: | --- |
| chat_grounding | 12/12 | Every case named a retrieved dish with no dietary/allergen term violation. |
| meal_plan | 7/12 | Seven produced complete day/slot coverage with no dietary, quantity or nutrition-plausibility violation. |
| pantry_photo | 12/12, precision 1.0, recall 1.0 | Precision 1.0 [every listed item was expected], recall 1.0 [every expected item was found] — but cases are synthetic text descriptions, not images, so this measures list extraction, not photo recognition. |
| recipe_generation | 2/12 | Only 2 recipes passed every check at once (see diagnosis below). |

## Recipe-generation diagnosis (no per-case rows available)

Per-case raw rows from this run are on the owner's machine, so the
exact failing check per case is not known here. From the scorer and
cases, the likely dominant cause is the strict allowed-ingredient
proxy, not necessarily unsafe recipes: each case allows only the same
20 ingredients (lentils, rice, quinoa, tofu, chickpeas, beans,
mushroom, tomato, onion, garlic, ginger, spinach, carrot, olive oil,
chicken, pasta, noodles, vegetable stock, cumin, turmeric) plus a
small staples list, and **one** unknown word in any ingredient line
fails the whole case. Ordinary recipe words outside that list —
lemon/lime, bell pepper, cucumber, coconut milk, soy sauce/tamari,
paprika, chili, coriander, curry powder, vinegar, or descriptors
like "red", "boneless", "rinsed", "juice", "zest" — each fail a case
even when the recipe is otherwise fine. Dietary/allergen term,
quantity, nutrition-plausibility and instruction checks can also
fail a case. So 2/12 [2 of 12 recipes passed all checks together]
is a strict all-or-nothing signal; it does not mean 10 recipes were
unsafe, and the failure split cannot be quoted without the raw rows.

## Comparison with previous run

This run followed prompt/validation strengthening (ac016f4,
recipe_gen + planner). Previous fixed-harness run: also 33/48,
median 895.66 ms, meal plan 6/12, recipe generation 3/12, chat
and pantry 12/12. **No overall gain** — meal plan +1, recipe
-1, within single-run noise; the stricter recipe prompt may
have traded one case. Do not quote this as an improvement.

## Limits

48 synthetic cases, one run, temperature 0, one model
(`gemini-3.5-flash-lite`): a regression signal, not a quality or
safety rate. Pantry cases are text, not photos. Meal-plan scoring
checks structure/coverage and term violations, not whether meals are
good. An earlier same-day run printed 24/48 but was invalidated by
harness prompt/scorer bugs (prompts omitted the required format and
allowed list; pantry prompts had no description and empty answers
passed); that run is superseded by this one and must not be quoted.
Only this summary is committed; per-case rows remain local.
