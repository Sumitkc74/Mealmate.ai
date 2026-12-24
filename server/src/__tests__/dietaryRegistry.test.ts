/**
 * Sections 1-2: hard dietary constraints, canonical ingredient
 * registry, tofu != fish, fallback-search dietary screening.
 */
import { findDietaryConflict, hardDietaryTerms } from '../utils/dietary';
import {
  canonicalIngredientId,
  sameIngredient,
} from '../utils/ingredientRegistry';
import { ingredientNamesMatch } from '../utils/ingredientMatch';
import { keywordRank } from '../utils/semanticFallback';

describe('canonical ingredient registry', () => {
  it('folds aliases to one id', () => {
    expect(canonicalIngredientId('Scallions')).toBe('green-onion');
    expect(canonicalIngredientId('spring onion')).toBe('green-onion');
    expect(sameIngredient('aubergine', 'eggplant')).toBe(true);
    expect(ingredientNamesMatch('scallion', 'green onions')).toBe(true);
  });

  it('tofu is not fish', () => {
    expect(canonicalIngredientId('tofu')).not.toBe(canonicalIngredientId('fish'));
    expect(sameIngredient('tofu', 'fish')).toBe(false);
    expect(ingredientNamesMatch('tofu', 'fish')).toBe(false);
    expect(findDietaryConflict(['tofu'], ['vegetarian'])).toBeNull();
    expect(findDietaryConflict(['fish'], ['vegetarian'])).not.toBeNull();
  });
});

describe('hard dietary constraints vs soft preferences', () => {
  it('only named diets are hard', () => {
    expect([...hardDietaryTerms(['vegan', 'keto', 'Gluten-Free']).keys()]).toEqual([
      'vegan',
      'Gluten-Free',
    ]);
    expect(findDietaryConflict(['pasta', 'cheese'], ['keto'])).toBeNull();
  });

  it('vegan excludes animal products but not plant look-alikes', () => {
    expect(findDietaryConflict(['chicken breast'], ['vegan'])).toEqual({
      ingredient: 'chicken breast',
      preference: 'vegan',
    });
    expect(
      findDietaryConflict(
        ['eggplant', 'coconut milk', 'peanut butter', 'coconut cream', 'tofu'],
        ['vegan']
      )
    ).toBeNull();
  });

  it('pescatarian allows fish, vegetarian does not', () => {
    expect(findDietaryConflict(['salmon'], ['pescatarian'])).toBeNull();
    expect(findDietaryConflict(['salmon'], ['vegetarian'])).not.toBeNull();
    expect(findDietaryConflict(['beef'], ['pescatarian'])).not.toBeNull();
  });

  it('gluten-free / dairy-free use whole-word matching', () => {
    expect(findDietaryConflict(['almond flour'], ['gluten-free'])).toBeNull();
    expect(findDietaryConflict(['pasta'], ['gluten-free'])).not.toBeNull();
    expect(findDietaryConflict(['oat milk'], ['dairy-free'])).toBeNull();
    expect(findDietaryConflict(['cheese'], ['dairy-free'])).not.toBeNull();
  });
});

describe('keyword fallback search honours hard diets', () => {
  it('screened list excludes conflicting recipes before ranking', () => {
    const recipes = [
      { title: 'Chicken Pasta', tags: ['pasta'], ingredients: [{ name: 'chicken' }, { name: 'pasta' }] },
      { title: 'Tofu Pasta', tags: ['pasta'], ingredients: [{ name: 'tofu' }, { name: 'pasta' }] },
    ];
    // This is the screening aiRoutes applies before keywordRank.
    const screened = recipes.filter(
      (r) => !findDietaryConflict(r.ingredients.map((i) => i.name), ['vegan'])
    );
    const ranked = keywordRank(screened, 'pasta', 10);
    expect(ranked.map((r) => r.recipe.title)).toEqual(['Tofu Pasta']);
  });
});
