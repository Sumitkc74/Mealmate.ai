# Duplicate / near-duplicate recipe scan

- Scope: library seed files, 70 recipes, 2415 pairs compared.
- Similarity: Jaccard (shared / union) over stemmed title tokens (leading cuisine word dropped) and over ingredient head tokens.
- Flagged when title >= 0.34, ingredient >= 0.45, or combined >= 0.40. A flag means "review", not "delete": regional variants of one dish are legitimate library entries.
- Exact id/title duplicates: 0.

| A | B | Title | Ingredients | Combined |
| --- | --- | ---: | ---: | ---: |
| Polish Potato and Cheese Pierogi (`polish-potato-cheese-pierogi`) | Russian Potato Vareniki (`russian-potato-vareniki`) | 0.200 | 0.737 | 0.468 |
| Senegalese Chicken Yassa (`senegalese-chicken-yassa`) | Jamaican Jerk Chicken (`jamaican-jerk-chicken`) | 0.333 | 0.471 | 0.402 |
| Cambodian Fish Amok (`cambodian-fish-amok`) | Indonesian Beef Rendang (`indonesian-beef-rendang`) | 0.000 | 0.600 | 0.300 |
| Russian Potato Vareniki (`russian-potato-vareniki`) | German Käsespätzle (`german-kasespatzle`) | 0.000 | 0.524 | 0.262 |
| Nepali Chicken Momos (`nepali-chicken-momos`) | Levantine Falafel with Pita (`levantine-falafel-with-pita`) | 0.000 | 0.500 | 0.250 |
| Swedish Meatballs with Lingonberry (`swedish-meatballs`) | Russian Potato Vareniki (`russian-potato-vareniki`) | 0.000 | 0.500 | 0.250 |
| Turkish Imam Bayildi (`turkish-imam-bayildi`) | Lebanese Mujadara (`lebanese-mujadara`) | 0.000 | 0.480 | 0.240 |
| Turkish Imam Bayildi (`turkish-imam-bayildi`) | French Ratatouille (`french-ratatouille`) | 0.000 | 0.478 | 0.239 |
| French Ratatouille (`french-ratatouille`) | Italian Eggplant Parmigiana (`italian-eggplant-parmigiana`) | 0.000 | 0.478 | 0.239 |
| Nepali Chicken Momos (`nepali-chicken-momos`) | Indian Chana Masala (`indian-chana-masala`) | 0.000 | 0.464 | 0.232 |
| Spanish Tortilla Española (`spanish-tortilla-espanola`) | Portuguese Caldo Verde (Vegetarian) (`portuguese-caldo-verde-vegetarian`) | 0.000 | 0.455 | 0.227 |
