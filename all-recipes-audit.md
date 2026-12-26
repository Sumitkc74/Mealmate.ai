# MealMate recipe audit — all 4 recipes (live data, Nov 21 2026 ~13:00 PST)

All four recipes belong to the same owner (6a29c6bdd2c5aa3d4148c337).
PATCH /api/recipes/:id is owner-only, so every fix below needs the owner's
sign-in (one live-browser session covers all of them).

## Pho (6a2b2af19fce3b2c63767c72) — NEEDS FULL UPDATE (prepared)
- Missing: description, tags, image (null), nutrition.
- Ingredients: only "beef 100g" — the instruction text mentions ~20 items.
- Instructions: 1 blob with 9 steps embedded — must be split into 9 steps.
- Times/servings wrong vs the text: record says prep 10 / cook 20 / servings 2;
  the text serves 6 bowls and simmers 1.5h + 4-5h.
- Full corrected record: workspace/deploy-review/mealmate/pho-update-proposal.md
  (21 ingredients, 9 steps, description, tags [soup, noodle, beef],
  prep 30 / cook 360 / servings 6, Pollinations image verified 200, 43KB).
- NEEDS HIS CONFIRMATION: 6 servings / 6h cook.

## Chicken Biryani (6a2a1640a1bab14f22c673f0) — TITLE WRONG + IMAGE WRONG
- Ingredients (23, with quantities), instructions (9 proper steps), nutrition
  (full: 535 kcal, 16P/94C/10F, fiber 8, sugar 7, sodium 580), tags (5),
  times (prep 30 / cook 70 / servings 4) — all complete and consistent.
- TITLE MISMATCH: title says "Chicken Biryani", but the description,
  ingredients (cremini mushrooms, chickpeas — no chicken) and tags (vegan)
  are a VEGAN mushroom-chickpea biryani.
  Proposed: rename to "Mushroom & Chickpea Biryani" (slug stays
  chicken-biryani; the app links by id, so nothing breaks).
  NEEDS HIS CONFIRMATION: rename, or keep the title and change the dish?
- IMAGE: /static/recipe-images/5eca4d3496935b96a97668e7.jpg — the cached file
  is stuffed mushrooms, not biryani, and it hangs/errors in the browser
  (loads fine directly and via curl). The cache names files by sha1 of the
  original remote URL, which is not stored, so the source can't be recovered.
  Proposed: replace with a direct remote photo, same pattern as English
  Breakfast:
  https://image.pollinations.ai/prompt/Vegetable%20biryani%2C%20indian%20cuisine%2C%20fragrant%20basmati%20rice%20with%20mushrooms%20and%20chickpeas%2C%20food%20photography%2C%20professional%20plating%2C%20top%20down%2C%20natural%20light?width=600&height=400&nologo=true&seed=2209
  (verified 200 image/jpeg, 55KB; seed 7311 also 200, 57KB).
- MINOR: ingredient "water or vegetable broth, 3 cup" vs steps: step 6 boils
  the rice in 4 cups (drained), step 8 adds 0.5 cup for dum.
  Proposed: two lines — "water (for boiling rice), 4 cup" and
  "water or vegetable broth, 0.5 cup".

## English Breakfast (6a29d039856a32da2868c52e) — COMPLETE, NO CHANGES
- Description, cuisine british, 5 tags, prep 10 / cook 20 / servings 2 /
  difficulty easy, Pollinations image (works), full nutrition
  (580 kcal, 56P/40C/31F, fiber 12, sugar 5, sodium 1250), 11 ingredients
  with quantities, 8 proper steps. Times and servings match the steps
  (bake 15-20 min; 4 sausages / 4 bacon / 2 eggs for 2 plates).

## Chicken Alfredo Pasta (6a29c8d0d2c5aa3d4148c341) — INSTRUCTIONS + NUTRITION
- Description, cuisine italian, 5 tags, prep 10 / cook 20 / servings 2 /
  difficulty medium, Unsplash image (works), 9 ingredients with quantities —
  all present.
- Instructions: 1 blob (315 chars) with 8 steps separated by newlines — must
  be split into 8 separate steps (text is clean, no new wording needed):
  1. Cook pasta according to package instructions and drain.
  2. Slice and season chicken with salt and pepper.
  3. Melt butter in a skillet and sauté garlic.
  4. Add chicken and cook until done.
  5. Pour in cream and simmer briefly.
  6. Stir in parmesan until the sauce is smooth.
  7. Toss pasta with the sauce.
  8. Garnish with parsley and serve.
- Nutrition PARTIAL: calories 750, protein 42, carbs 52, fat 39 — missing
  fiber, sugar, sodium (the other two complete recipes carry all 7 fields).
  Proposed: fill via the app's own estimate-nutrition feature during the
  edit session, or leave the 4 fields as-is. Do NOT invent numbers.

## Decisions needed before applying
1. Pho: confirm servings 6, prep 30, cook 360 (6h).
2. Biryani: rename to "Mushroom & Chickpea Biryani"? (title vs content)
3. Alfredo nutrition: fill via estimate-nutrition during the session, or leave?
4. Owner sign-in via the live browser to apply all three edits in one session.
