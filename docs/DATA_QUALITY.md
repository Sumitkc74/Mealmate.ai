# Recipe data quality — audit and guards

Last audit: Dec 25, 2026, over the 70 curated seed recipes in
`server/src/scripts/libraryRecipes{,2,3}.json` (the live library's
99 recipes include 29 older ones that predate these files and are
not covered here). No live database was read or written for this
audit.

## What was checked

- Dietary tags (`vegan`, `vegetarian`, `gluten-free`, `dairy-free`)
  against the actual ingredient list, using the same hard-constraint
  term lists the app enforces (`server/src/utils/dietary.ts`).
- Allergen-bearing ingredients named plainly enough for the allergen
  hierarchy to catch (e.g. tamari still reads as soy; peanut butter
  as peanut).
- Duplicate slugs, titles, same-dish variants, and duplicate
  ingredients inside a recipe.
- Nutrition plausibility per serving: reference ranges (seed data
  spans 210–780 kcal, sodium 40–1420 mg), fiber/sugar not exceeding
  total carbs, and Atwater consistency (4/4/9 kcal per gram of
  protein/carbs/fat; largest seed deviation 26 kcal).
- Sustainability coverage: every seed ingredient against
  `ai-service/data/ingredient_metadata.json` — 862/862 matched, so
  no library recipe rests on the generic pantry-default factor.
  Guarded by `test_seed_library_ingredients_all_match_sustainability_table`
  in `ai-service/tests/test_sustainability.py`.
- Regional prices and exchange rates carry source + date end to end
  (BLS → FRED fallback for USD, WFP/HDX for NPR, Frankfurter daily
  reference rates for conversion, labelled built-in static fallback;
  see `REGIONAL_PRICING.md`). No gap found Dec 25, 2026.

## Errors found and fixed in the seed data (Dec 25, 2026)

- Burmese Tea Leaf Salad was tagged `vegan` but listed optional
  dried shrimp. The shrimp line is removed; a note in the last step
  says the traditional version adds it and is not vegan.
- Four `gluten-free` recipes listed gluten as written: Egyptian Ful
  Medames (warm pita breads), Israeli Shakshuka and Portuguese
  Caldo Verde (crusty bread for serving) now specify gluten-free
  bread; Indonesian Gado-Gado and Filipino Laing used regular soy
  sauce and now use tamari.
- Portuguese Pastel de Nata is meatless but had no `vegetarian`
  tag; added.

Naturally gluten-free flours (chickpea flour in Shiro Wat, maize
flour for ugali) keep their correct names. The seed validator
treats them as gluten-free; note the search-time matcher still
sees the generic word "flour", so those recipes are excluded by a
gluten-free search filter despite the correct tag — a matcher
limitation to fix in search, not by renaming the food.

## Guards so it stays fixed

`validateLibraryRecipes` (`server/src/scripts/seedLibraryRecipes.ts`)
now rejects, before anything can be seeded: a dietary tag its
ingredients break, implausible nutrition (ranges, fiber/sugar over
carbs, Atwater mismatch), duplicate ingredients, plus the earlier
duplicate slug/title/dish, mojibake, missing quantity/unit, and
missing Wikimedia image credit checks. Covered by
`server/src/__tests__/seedLibraryRecipes.test.ts`.

## Live-copy caveat

Seeding is insert-only: a recipe already in the database is skipped,
never overwritten. The Dec 25 seed fixes therefore do **not**
change the live copies of those six recipes; an admin must apply
the same edits in the app (or delete and re-seed) for the live
library to match. Until then the live Burmese Tea Leaf Salad still
lists dried shrimp under a vegan tag, and the four gluten-free
recipes still list wheat bread / soy sauce.
