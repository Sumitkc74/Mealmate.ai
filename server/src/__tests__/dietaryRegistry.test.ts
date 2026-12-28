/**
 * Sections 1-2: hard dietary constraints, canonical ingredient
 * registry, tofu != fish, fallback-search dietary screening.
 */
import {
  findDietaryConflict,
  hardDietaryTerms,
  hasRequiredIngredients,
  parseSearchIntent,
  requiredIngredientGroups,
} from '../utils/dietary';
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

describe('search-query dietary intent is a hard filter', () => {
  it('parses meatless/quick and friends; negations do not trigger', () => {
    expect(parseSearchIntent('quick meatless dinner')).toEqual({
      dietaryPreferences: ['vegetarian'],
      maxTotalMinutes: 30,
      maxTotalMinutesExclusive: false,
      requiredIngredients: [],
    });
    expect(parseSearchIntent('fast vegan gluten-free nut-free lunch')).toEqual({
      dietaryPreferences: ['vegan', 'gluten-free', 'nut-free'],
      maxTotalMinutes: 30,
      maxTotalMinutesExclusive: false,
      requiredIngredients: [],
    });
    expect(parseSearchIntent('dairy-free dinner under 20 minutes')).toEqual({
      dietaryPreferences: ['dairy-free'],
      maxTotalMinutes: 20,
      maxTotalMinutesExclusive: true,
      requiredIngredients: [],
    });
    expect(parseSearchIntent('non-vegetarian dinner')).toEqual({
      dietaryPreferences: [],
      maxTotalMinutes: null,
      maxTotalMinutesExclusive: false,
      requiredIngredients: [],
    });
    expect(findDietaryConflict(['almond'], ['nut-free'])).not.toBeNull();
    expect(findDietaryConflict(['salmon'], ['meatless'])).not.toBeNull();
  });

  it('keyword fallback: "quick meatless dinner" excludes meat, fish and slow recipes', () => {
    const recipes = [
      { title: 'Beef Dinner', tags: ['dinner', 'quick'], prepTime: 5, cookTime: 10, ingredients: [{ name: 'beef' }] },
      { title: 'Chicken Dinner', tags: ['dinner'], prepTime: 5, cookTime: 10, ingredients: [{ name: 'chicken breast' }] },
      { title: 'Salmon Dinner', tags: ['dinner'], prepTime: 5, cookTime: 10, ingredients: [{ name: 'salmon' }] },
      { title: 'Slow Tofu Dinner', tags: ['dinner', 'quick'], prepTime: 40, cookTime: 50, ingredients: [{ name: 'tofu' }] },
      { title: 'Tofu Dinner', tags: ['dinner'], prepTime: 10, cookTime: 15, ingredients: [{ name: 'tofu' }, { name: 'rice' }] },
    ];
    const ranked = keywordRank(recipes, 'quick meatless dinner', 10);
    expect(ranked.map((r) => r.recipe.title)).toEqual(['Tofu Dinner']);
  });

  it('keyword fallback honours saved allergies/diets passed as constraints', () => {
    const recipes = [
      { title: 'Peanut Noodles', tags: ['dinner'], prepTime: 5, cookTime: 10, ingredients: [{ name: 'peanut' }, { name: 'noodles' }] },
      { title: 'Rice Noodles', tags: ['dinner'], prepTime: 5, cookTime: 10, ingredients: [{ name: 'rice noodles' }] },
    ];
    const ranked = keywordRank(recipes, 'noodles dinner', 10, {
      allergies: ['peanuts'],
      dietaryPreferences: ['gluten-free'],
    });
    expect(ranked.map((r) => r.recipe.title)).toEqual(['Rice Noodles']);
  });
});


describe('mandatory ingredients named in the search words', () => {
  it('parses chicken as mandatory; negated foods are exclusions, not asks', () => {
    expect(parseSearchIntent('Chicken dinner in under 20 minutes')).toEqual({
      dietaryPreferences: [],
      maxTotalMinutes: 20,
      maxTotalMinutesExclusive: true,
      requiredIngredients: [['chicken']],
    });
    expect(requiredIngredientGroups('Vegan dinner without soy in under 5 minutes')).toEqual([]);
    expect(requiredIngredientGroups('no mushroom or onion rice')).toEqual([]);
    expect(requiredIngredientGroups('mushroom-free rice')).toEqual([]);
    expect(requiredIngredientGroups('egg substitute recipes')).toEqual([]);
    expect(requiredIngredientGroups('not too spicy chicken')).toEqual([['chicken']]);
  });

  it('any-of groups, generic expansion, aliases and phrases', () => {
    expect(requiredIngredientGroups('egg or tuna sandwich')).toEqual([['egg', 'tuna']]);
    expect(requiredIngredientGroups('fish dinner')[0]).toContain('salmon');
    expect(requiredIngredientGroups('shrimp dinner')).toEqual([['shrimp', 'prawn']]);
    // "coconut milk" must not also require dairy milk.
    expect(requiredIngredientGroups('coconut milk curry')).toEqual([
      ['coconut milk', 'coconut'],
    ]);
    // Starch/dish-form words stay semantic, not mandatory.
    expect(requiredIngredientGroups('pastas')).toEqual([]);
    // Garnish/seasoning and non-protein "with" asks are preferences,
    // not hard filters; a protein after "with" stays mandatory.
    expect(requiredIngredientGroups('healthy salmon dinner with lemon')).toEqual([['salmon']]);
    expect(requiredIngredientGroups('quinoa salad with feta')).toEqual([['quinoa']]);
    expect(requiredIngredientGroups('leafy green salad with chicken')).toEqual([['chicken']]);
    expect(requiredIngredientGroups('shrimp garlic noodles')).toEqual([['shrimp', 'prawn']]);
  });

  it('matching is whole-word and stock/seasoning mentions do not count', () => {
    const chicken = requiredIngredientGroups('chicken dinner');
    expect(hasRequiredIngredients(['Greek Chicken Souvlaki', 'chicken breast'], chicken)).toBe(true);
    expect(hasRequiredIngredients(['Lemon Garlic Salmon', 'salmon'], chicken)).toBe(false);
    expect(hasRequiredIngredients(['Beef Tacos', 'ground beef'], chicken)).toBe(false);
    // Mapo tofu seasoned with chicken stock is not a chicken dish.
    expect(
      hasRequiredIngredients(['Chinese Mapo Tofu', 'tofu', 'chicken or vegetable stock'], chicken)
    ).toBe(false);
    expect(
      hasRequiredIngredients(['Eggplant Bake', 'eggplant'], requiredIngredientGroups('egg dish'))
    ).toBe(false);
    expect(
      hasRequiredIngredients(
        ['Prawn Curry', 'prawns'],
        requiredIngredientGroups('shrimp dinner')
      )
    ).toBe(true);
    expect(
      hasRequiredIngredients(
        ['Cheese Pasta', 'dairy-free cheese'],
        requiredIngredientGroups('cheese dinner')
      )
    ).toBe(true);
  });
});

describe('time cap boundary: "under 20" is exclusive, "<=20" inclusive', () => {
  it('parses exclusive vs inclusive phrasings', () => {
    const cap = (q: string) => {
      const intent = parseSearchIntent(q);
      return [intent.maxTotalMinutes, intent.maxTotalMinutesExclusive];
    };
    // Exclusive: exactly 20 minutes does not fit.
    expect(cap('chicken dinner under 20 minutes')).toEqual([20, true]);
    expect(cap('chicken dinner in under 20 minutes')).toEqual([20, true]);
    expect(cap('dinner less than 20 minutes')).toEqual([20, true]);
    expect(cap('dinner below 20 minutes')).toEqual([20, true]);
    expect(cap('dinner <20 minutes')).toEqual([20, true]);
    expect(cap('dinner < 20 minutes')).toEqual([20, true]);
    // Inclusive: exactly 20 minutes fits.
    expect(cap('dinner within 20 minutes')).toEqual([20, false]);
    expect(cap('dinner at most 20 minutes')).toEqual([20, false]);
    expect(cap('dinner no more than 20 minutes')).toEqual([20, false]);
    expect(cap('dinner max 20 minutes')).toEqual([20, false]);
    expect(cap('dinner <=20 minutes')).toEqual([20, false]);
    expect(cap('dinner in 20 minutes or less')).toEqual([20, false]);
    expect(cap('20-minute dinner')).toEqual([20, false]);
    expect(cap('dinner in 20 minutes')).toEqual([20, false]);
    // "quick" is an inclusive 30 cap; combining keeps the stricter.
    expect(cap('quick dinner')).toEqual([30, false]);
    expect(cap('quick dinner under 45 minutes')).toEqual([30, false]);
    expect(cap('quick dinner under 20 minutes')).toEqual([20, true]);
    expect(cap('slow Sunday stew')).toEqual([null, false]);
  });

  it('keyword fallback excludes exactly-20 for "under 20", includes it for "within 20"', () => {
    const recipes = [
      { title: 'Exact Chicken Dinner', tags: ['dinner'], prepTime: 10, cookTime: 10, ingredients: [{ name: 'chicken' }] },
      { title: 'Fast Chicken Dinner', tags: ['dinner'], prepTime: 9, cookTime: 10, ingredients: [{ name: 'chicken' }] },
    ];
    const titles = (q: string, constraints = {}) =>
      keywordRank(recipes, q, 10, constraints).map((r) => r.recipe.title);
    expect(titles('chicken dinner under 20 minutes')).toEqual(['Fast Chicken Dinner']);
    expect(titles('chicken dinner within 20 minutes').sort()).toEqual([
      'Exact Chicken Dinner',
      'Fast Chicken Dinner',
    ]);
    // An inclusive caller cap cannot widen an exclusive query cap.
    expect(titles('chicken dinner under 20 minutes', { maxTotalMinutes: 20 })).toEqual([
      'Fast Chicken Dinner',
    ]);
    // Nor can an inclusive query widen an exclusive caller cap.
    expect(
      titles('chicken dinner within 20 minutes', {
        maxTotalMinutes: 20,
        maxTotalMinutesExclusive: true,
      })
    ).toEqual(['Fast Chicken Dinner']);
  });
});
