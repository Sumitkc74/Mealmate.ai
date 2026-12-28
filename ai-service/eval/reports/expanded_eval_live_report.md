# Expanded AI evaluation — live run (Dec 26, 2026, scorer-fixed harness)

Run by the project owner locally on 9bcc139
(`--live --confirm-quota --fresh`, 48 synthetic, author-written
cases, temperature 0, 5 s pacing, key from local `ai-service/.env`):
**47/48 passed, median latency 1108.78 ms** [typical call time
including network; pacing sleep is between calls, not in the timing].

| Kind | Passed | Reading |
| --- | ---: | --- |
| chat_grounding | 12/12 | Every case named a retrieved dish with no dietary/allergen term violation. |
| meal_plan | 12/12 | Every plan produced complete day/slot coverage with no dietary, quantity or nutrition-plausibility violation. |
| pantry_photo | 12/12, precision 1.0, recall 1.0 | Precision 1.0 [every listed item was expected], recall 1.0 [every expected item was found] — but cases are synthetic text descriptions, not images, so this measures list extraction, not photo recognition. |
| recipe_generation | 11/12 | 11 recipes passed every check at once; only gen-05 failed (see resolution below). |

## Why earlier runs scored 33/48

Two earlier same-day runs passed 33/48 (meal plan 6/12 then 7/12,
recipe generation 3/12 then 2/12, chat and pantry 12/12).
Owner-supplied per-case rows showed those failures were mostly
measurement bugs, not model output:

- Recipe generation: every flagged "invented ingredient" line was
  an allowed ingredient plus a prep descriptor/unit/plural or a
  staple ("1 cup lentils, rinsed", "200g tomatoes, chopped",
  "Water as needed", "Salt and pepper to taste"), with no
  dietary/quantity/nutrition/instruction violations. The scorer
  now strips descriptors/units, folds plurals, and treats
  water/salt/pepper/oil as staples; genuinely unlisted ingredients
  (lemon, cucumber, paprika) still flag.
- Meal plan: failures were butter/milk terms in vegan/dairy-allergy
  cases where the prompt gave only a bare dietary label
  ("Dietary: vegan"), and the scorer flagged safe compounds
  (peanut butter, plant milks, vegan cheese). The live prompt now
  spells out every forbidden term, and the scorer no longer flags
  safe compounds (genuine dairy, peanut butter for a peanut
  allergy, and soy milk for a soy allergy still flag).

So 33/48 → 47/48 mainly reflects fixing the measurement, not a
proven model improvement. Do not quote it as one.

## Limits

48 synthetic, author-written cases, one run, temperature 0, one
model (`gemini-3.5-flash-lite`): a regression signal, not a quality
or safety rate. Recipe generation is all-or-nothing against a
strict 20-ingredient allowed list, so 11/12 is not a safety rate
and gen-05's failure does not by itself mean an unsafe recipe.
Pantry cases are text, not photos. Meal-plan scoring checks
structure/coverage and term violations, not whether meals are
good. An earlier same-day run printed 24/48 but was invalidated by
harness prompt/scorer bugs (prompts omitted the required format and
allowed list; pantry prompts had no description and empty answers
passed); that run is superseded and must not be quoted. Only this
summary is committed; per-case rows remain local.

## gen-05 resolution (Dec 27, 2026)

The owner's checkpoint row showed gen-05's only violation was
`invented ingredients: ['* 100g tofu, crumbled']`, with no
dietary, quantity, nutrition or instruction issues. Tofu was on
the case's allowed list; the scorer flagged the line because
"crumbled" was not a known prep descriptor -- a scorer bug, not
an invented ingredient or unsafe recipe. The scorer now strips
the bullet/quantity prefix and knows "crumbled" (regression test
with the exact line), so re-scoring that row passes the invented
check; the as-run result above stays 47/48, and no new live run
was made for this.
