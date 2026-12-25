# Duplicate / near-duplicate recipe scan

- Scope: expanded eval corpus, 134 recipes, 8911 pairs compared.
- Similarity: Jaccard (shared / union) over stemmed title tokens (leading cuisine word dropped) and over ingredient head tokens.
- Flagged when title >= 0.34, ingredient >= 0.45, or combined >= 0.40. A flag means "review", not "delete": regional variants of one dish are legitimate library entries.
- Exact id/title duplicates: 0.

| A | B | Title | Ingredients | Combined |
| --- | --- | ---: | ---: | ---: |
| Ratatouille (`ratatouille`) | French Ratatouille (`french-ratatouille`) | 1.000 | 0.556 | 0.778 |
| Pad Thai (`pad-thai`) | Thai Vegetarian Pad Thai (`thai-vegetarian-pad-thai`) | 1.000 | 0.375 | 0.688 |
| Shakshuka (`shakshuka`) | Israeli Shakshuka (`israeli-shakshuka`) | 1.000 | 0.348 | 0.674 |
| Chicken Stir Fry (`chicken-stir-fry`) | Crispy Tofu Stir Fry (`tofu-stir-fry`) | 0.500 | 0.615 | 0.558 |
| Egg Fried Rice (`egg-fried-rice`) | Kimchi Fried Rice (`kimchi-fried-rice`) | 0.500 | 0.583 | 0.542 |
| Polish Potato and Cheese Pierogi (`polish-potato-cheese-pierogi`) | Russian Potato Vareniki (`russian-potato-vareniki`) | 0.200 | 0.737 | 0.468 |
| Tomato Basil Pasta (`tomato-pasta`) | Basil Pesto Pasta (`pesto-pasta`) | 0.500 | 0.417 | 0.458 |
| Roasted Tomato Soup (`tomato-soup`) | Roasted Pumpkin Soup (`pumpkin-soup`) | 0.500 | 0.417 | 0.458 |
| Tabbouleh Salad (`tabbouleh`) | Lebanese Tabbouleh (`lebanese-tabbouleh`) | 0.500 | 0.412 | 0.456 |
| Classic Greek Salad (`greek-salad`) | Tabbouleh Salad (`tabbouleh`) | 0.500 | 0.308 | 0.404 |
| Senegalese Chicken Yassa (`senegalese-chicken-yassa`) | Jamaican Jerk Chicken (`jamaican-jerk-chicken`) | 0.333 | 0.471 | 0.402 |
| Spicy Tuna Sushi Bowl (`sushi-bowl`) | Veggie Sushi Roll (`veggie-sushi-roll`) | 0.200 | 0.600 | 0.400 |
| Hearty Lentil Soup (`lentil-soup`) | Minestrone Soup (`minestrone`) | 0.333 | 0.462 | 0.397 |
| Classic Greek Salad (`greek-salad`) | Caprese Salad (`caprese-salad`) | 0.500 | 0.214 | 0.357 |
| Classic Greek Salad (`greek-salad`) | Cobb Salad (`cobb-salad`) | 0.500 | 0.125 | 0.312 |
| Cambodian Fish Amok (`cambodian-fish-amok`) | Indonesian Beef Rendang (`indonesian-beef-rendang`) | 0.000 | 0.600 | 0.300 |
| Chicken Noodle Soup (`chicken-noodle-soup`) | Taiwanese Beef Noodle Soup (`taiwanese-beef-noodle-soup`) | 0.500 | 0.081 | 0.291 |
| Classic Greek Salad (`greek-salad`) | Thai Papaya Salad (`thai-papaya-salad`) | 0.500 | 0.059 | 0.279 |
| Russian Potato Vareniki (`russian-potato-vareniki`) | German Käsespätzle (`german-kasespatzle`) | 0.000 | 0.524 | 0.262 |
| Caprese Salad (`caprese-salad`) | Margherita Pizza (`margherita-pizza`) | 0.000 | 0.500 | 0.250 |
| Mediterranean Quinoa Bowl (`quinoa-bowl`) | Tabbouleh Salad (`tabbouleh`) | 0.000 | 0.500 | 0.250 |
| Nepali Chicken Momos (`nepali-chicken-momos`) | Levantine Falafel with Pita (`levantine-falafel-with-pita`) | 0.000 | 0.500 | 0.250 |
| Swedish Meatballs with Lingonberry (`swedish-meatballs`) | Russian Potato Vareniki (`russian-potato-vareniki`) | 0.000 | 0.500 | 0.250 |
| Turkish Imam Bayildi (`turkish-imam-bayildi`) | Lebanese Mujadara (`lebanese-mujadara`) | 0.000 | 0.480 | 0.240 |
| Turkish Imam Bayildi (`turkish-imam-bayildi`) | French Ratatouille (`french-ratatouille`) | 0.000 | 0.478 | 0.239 |
| French Ratatouille (`french-ratatouille`) | Italian Eggplant Parmigiana (`italian-eggplant-parmigiana`) | 0.000 | 0.478 | 0.239 |
| Nepali Chicken Momos (`nepali-chicken-momos`) | Indian Chana Masala (`indian-chana-masala`) | 0.000 | 0.464 | 0.232 |
| Classic Greek Salad (`greek-salad`) | Mediterranean Quinoa Bowl (`quinoa-bowl`) | 0.000 | 0.462 | 0.231 |
| Shakshuka (`shakshuka`) | Stuffed Bell Peppers (`stuffed-peppers`) | 0.000 | 0.462 | 0.231 |
| Tomato Basil Pasta (`tomato-pasta`) | Caprese Salad (`caprese-salad`) | 0.000 | 0.455 | 0.227 |
| Spanish Tortilla Española (`spanish-tortilla-espanola`) | Portuguese Caldo Verde (Vegetarian) (`portuguese-caldo-verde-vegetarian`) | 0.000 | 0.455 | 0.227 |
