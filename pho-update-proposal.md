# Pho recipe update — proposed full record (from the live record's own instruction text)

Live recipe id: 6a2b2af19fce3b2c63767c72 (slug pho-mqa0sdys, owner 6a29c6bdd2c5aa3d4148c337).
Current record: 1 ingredient (beef 100g), 1 instruction blob (9 steps in one string),
prep 10 / cook 20 / servings 2, no description, no tags, no image.
Source for everything below is the recipe's own instruction text — no invented
quantities (only water has one in the text: 5 quarts).

## Changes
- description: "Vietnamese beef noodle soup: aromatic spiced broth poured over rice noodles and thinly sliced beef, served with fresh herbs, bean sprouts, lime, and sauces."
- cuisine: vietnamese (unchanged)
- difficulty: medium (unchanged)
- tags: ["soup", "noodle", "beef"]
- prepTime: 30, cookTime: 360, servings: 6 (the text serves 6 bowls; 1.5h + 4-5h simmer)
- imageUrl: https://image.pollinations.ai/prompt/Pho%2C%20vietnamese%20cuisine%2C%20beef%20noodle%20soup%2C%20food%20photography%2C%20professional%20plating%2C%20top%20down%2C%20natural%20light?width=600&height=400&nologo=true&seed=1123
  (verified 200 image/jpeg, 43KB, same Pollinations pattern as English Breakfast)

## Ingredients (quantity only where the text gives one)
1. beef bones
2. beef brisket
3. eye of round, raw
4. onions
5. ginger
6. star anise
7. cloves
8. cinnamon
9. cardamom
10. coriander seeds
11. rock sugar
12. salt
13. fish sauce
14. rice noodles
15. white onions, thin
16. scallions
17. cilantro
18. fresh herbs, for serving
19. bean sprouts
20. lime
21. water, 5 quarts

## Instructions (9 separate steps; "Step N:" labels dropped, the UI numbers them)
1. Parboil the bones. Place the beef bones in a large stockpot, cover with cold water, and bring to a rolling boil for 10 minutes to release impurities. Drain the bones and rinse them thoroughly under cold water. Wash the pot completely.
2. Char the aromatics. Place the halved onions and ginger directly over a gas flame or under a broiler until skin is blackened and charred (about 10–15 minutes). Scrape off the worst of the blackened skin and rinse.
3. Toast the spices. In a dry skillet over medium-low heat, toast the star anise, cloves, cinnamon, cardamom, and coriander seeds for 3–4 minutes until highly fragrant. Place them in a spice pouch or cheesecloth.
4. Simmer the broth. Return the clean bones and the beef brisket to the clean pot. Add 5 quarts of water. Bring to a gentle simmer, skimming any foam that rises to the top. Add the charred onion, ginger, spice pouch, rock sugar, and salt.
5. Remove the brisket. Simmer gently uncovered for 1.5 hours. Remove the brisket chunk (it should be tender but not shredding) and submerge it in cold water for 10 minutes to prevent darkening, then wrap and refrigerate. Continue simmering the bone broth for another 4 to 5 hours.
6. Strain and season. Strain the broth through a fine-mesh strainer lined with cheesecloth. Discard the solids. Stir in the fish sauce. Taste and adjust with more salt or rock sugar if needed — the broth should be robust and highly seasoned.
7. Prep the noodles. Soak the rice noodles in warm water for 30 minutes, then boil them in a separate pot of water for 1–2 minutes until tender but chewy. Drain and divide among 6 large bowls.
8. Assemble. Thinly slice the cooked brisket. Atop the noodles in each bowl, arrange slices of cooked brisket and the raw eye of round. Top with a handful of thin white onions, scallions, and cilantro.
9. Serve. Bring the broth back to a rolling boil. Ladle the boiling broth directly over the raw beef in the bowls (the heat of the broth will cook it instantly). Serve immediately with the table platter of fresh herbs, sprouts, lime, and sauces.

## How to apply (owner-only endpoint)
PATCH /api/recipes/6a2b2af19fce3b2c63767c72 requires the owner's login
(createdBy 6a29c6bdd2c5aa3d4148c337). Apply via the edit form
(/recipes/6a2b2af19fce3b2c63767c72/edit) signed in as the owner, or via the API
with the owner's token. The update runs assertRecipeSafe + syncRecipesToRag.
