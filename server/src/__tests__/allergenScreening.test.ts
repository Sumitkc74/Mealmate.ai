/**
 * Allergen/diet screening hardening: implied allergens (pecorino is
 * cheese, worcestershire is anchovy), explicitly safe labels
 * ("gluten-free flour" must not be blocked), and screening every text
 * a generated recipe shows the user — not just its ingredients.
 * Mirror of ai-service/tests/test_allergen_screening.py.
 */
import {
  findAllergyConflict,
  generatedRecipeScreenTexts,
  ingredientMatchesTerm,
  mergeAllergies,
} from '../utils/allergens';
import {
  findDietaryConflict,
  parseSearchIntent,
  withinMaxTotalMinutes,
} from '../utils/dietary';

describe('implied allergen foods', () => {
  it.each([
    ['cheese', 'pecorino romano'],
    ['cheese', 'gruyere'],
    ['anchovy', 'worcestershire sauce'],
    ['fish', 'worcestershire sauce'],
    ['hazelnut', 'nutella'],
    ['milk', 'nutella'],
    ['tahini', 'hummus'],
    ['egg', 'aioli'],
    ['butter', 'croissant'],
    ['almond', 'marzipan'],
    ['soy', 'shoyu'],
  ])('%s matches %s', (term, ingredient) => {
    expect(ingredientMatchesTerm(ingredient, term)).toBe(true);
  });

  it('dairy allergy blocks a pecorino substitute; fish blocks worcestershire', () => {
    expect(findAllergyConflict(['pecorino romano'], ['dairy'])).not.toBeNull();
    expect(findAllergyConflict(['worcestershire sauce'], ['fish'])).not.toBeNull();
    expect(findDietaryConflict(['worcestershire sauce'], ['vegetarian'])).not.toBeNull();
    expect(findDietaryConflict(['plain Greek yogurt'], ['vegan'])).not.toBeNull();
  });
});

describe('explicitly safe labels are not blocked', () => {
  it.each([
    ['gluten', '1:1 gluten-free baking blend (with xanthan gum)'],
    ['flour', 'gluten-free flour'],
    ['flour', 'oat flour (certified gluten-free)'],
    ['cheese', 'dairy-free cheese'],
    ['egg', 'egg-free mayonnaise'],
    ['mayonnaise', 'egg-free mayonnaise'],
    ['peanut', 'no peanut'],
    ['soy', 'coconut aminos, free from soy and wheat'],
    ['wheat', 'coconut aminos, free from soy and wheat'],
    ['sugar', 'sugar-free jam'],
    ['egg', 'egg substitute'],
    ['butter', 'instead of butter, use olive oil'],
  ])('%s does not match %s', (term, ingredient) => {
    expect(ingredientMatchesTerm(ingredient, term)).toBe(false);
  });

  it('a negation does not hide a real second occurrence', () => {
    expect(ingredientMatchesTerm('cheese and dairy-free cheese', 'cheese')).toBe(true);
    expect(
      ingredientMatchesTerm('peanut-free kitchen, add peanut oil', 'peanut')
    ).toBe(true);
  });

  it('gluten-free diet keeps labelled gluten-free flour substitutes', () => {
    expect(
      findDietaryConflict(['1:1 gluten-free baking blend'], ['gluten-free'])
    ).toBeNull();
    expect(findDietaryConflict(['almond flour'], ['gluten-free'])).toBeNull();
    expect(findAllergyConflict(['almond flour'], ['tree-nuts'])).not.toBeNull();
  });
});

describe('generated recipe screening texts', () => {
  const recipe = {
    title: 'Rice Bowl',
    description: 'A simple bowl.',
    ingredients: [{ name: 'rice' }, { name: 'tomato' }],
    instructions: ['Cook the rice.', 'Serve with grated parmesan.'],
  };

  it('includes ingredients, title, description and steps', () => {
    expect(generatedRecipeScreenTexts(recipe)).toEqual([
      'rice',
      'tomato',
      'Rice Bowl',
      'A simple bowl.',
      'Cook the rice.',
      'Serve with grated parmesan.',
    ]);
  });

  it('catches an allergen hidden in the steps, not the ingredients', () => {
    const texts = generatedRecipeScreenTexts(recipe);
    expect(findAllergyConflict(texts, ['dairy'])).not.toBeNull();
    expect(findDietaryConflict(texts, ['vegan'])).not.toBeNull();
  });

  it('handles missing fields and empty texts', () => {
    expect(generatedRecipeScreenTexts({})).toEqual([]);
    expect(
      generatedRecipeScreenTexts({
        title: 'Soup',
        ingredients: [{ name: '' }, {}],
        instructions: ['', 'Boil.'],
      })
    ).toEqual(['Soup', 'Boil.']);
  });

  it('mergeAllergies branches: blanks and case-insensitive dupes', () => {
    expect(mergeAllergies([' Dairy ', ''], ['dairy', 'Soy'])).toEqual(['Dairy', 'Soy']);
    expect(mergeAllergies(undefined, undefined)).toEqual([]);
  });
});

describe('dietary helper branches', () => {
  it('withinMaxTotalMinutes: no ceiling, known total, tag-only evidence', () => {
    expect(withinMaxTotalMinutes({ prepTime: 90 }, null)).toBe(true);
    expect(withinMaxTotalMinutes({ prepTime: 90, tags: ['quick'] }, 30)).toBe(false);
    expect(withinMaxTotalMinutes({ totalTime: 20 }, 30)).toBe(true);
    expect(withinMaxTotalMinutes({ tags: [' Quick '] }, 30)).toBe(true);
    expect(withinMaxTotalMinutes({ tags: ['slow'] }, 30)).toBe(false);
    expect(withinMaxTotalMinutes({}, 30)).toBe(false);
    // Exclusive ("under 20") vs inclusive ("within 20") at exactly 20.
    expect(withinMaxTotalMinutes({ prepTime: 10, cookTime: 10 }, 20, true)).toBe(false);
    expect(withinMaxTotalMinutes({ prepTime: 10, cookTime: 10 }, 20, false)).toBe(true);
    expect(withinMaxTotalMinutes({ prepTime: 9, cookTime: 10 }, 20, true)).toBe(true);
    // A numeric tag proves only up to its own number.
    expect(withinMaxTotalMinutes({ tags: ['30-minute'] }, 30, true)).toBe(false);
    expect(withinMaxTotalMinutes({ tags: ['30-minute'] }, 30, false)).toBe(true);
    expect(withinMaxTotalMinutes({ tags: ['15-minute'] }, 20, true)).toBe(true);
    expect(withinMaxTotalMinutes({ tags: ['30-minute'] }, 20, false)).toBe(false);
  });

  it('parseSearchIntent: explicit cap wins over quick, negated diets ignored', () => {
    expect(parseSearchIntent('quick vegan dinner under 20 minutes')).toEqual({
      dietaryPreferences: ['vegan'],
      maxTotalMinutes: 20,
      maxTotalMinutesExclusive: true,
      requiredIngredients: [],
    });
    expect(parseSearchIntent('fast lunch')).toEqual({
      dietaryPreferences: [],
      maxTotalMinutes: 30,
      maxTotalMinutesExclusive: false,
      requiredIngredients: [],
    });
    expect(parseSearchIntent('non-vegetarian curry').dietaryPreferences).toEqual([]);
    expect(findDietaryConflict(['', 'rice'], ['vegan'])).toBeNull();
    expect(findDietaryConflict(['rice'], ['keto'])).toBeNull();
    expect(findDietaryConflict(['rice'], null)).toBeNull();
  });
});
