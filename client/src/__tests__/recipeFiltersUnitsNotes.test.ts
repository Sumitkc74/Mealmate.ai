import { describe, it, expect, beforeEach } from 'vitest';
import {
  collectCuisines,
  collectTags,
  hasNoSavedAllergen,
  matchesClientFilters,
  matchesDietary,
  matchesMealType,
  recipeTotalMinutes,
  MAX_TOTAL_TIME_OPTIONS,
} from '@/lib/recipeFilters';
import {
  convertQuantity,
  formatConvertedQuantity,
  loadUnitSystem,
  saveUnitSystem,
} from '@/lib/unitConversion';
import { loadRecipeNote, saveRecipeNote } from '@/lib/recipeNotes';

function recipe(overrides: Record<string, unknown> = {}) {
  return {
    prepTime: 10,
    cookTime: 20,
    tags: ['dinner'],
    ingredients: [{ name: 'rice' }],
    ...overrides,
  } as Parameters<typeof matchesClientFilters>[0];
}

describe('recipeFilters', () => {
  it('offers a 20-minute time filter for the quick mains', () => {
    expect(MAX_TOTAL_TIME_OPTIONS.map((o) => o.value)).toContain(20);
    const twenty = recipe({ prepTime: 5, cookTime: 15 });
    expect(matchesClientFilters(twenty, { maxTotalMinutes: 20 })).toBe(true);
    expect(matchesClientFilters(twenty, { maxTotalMinutes: 15 })).toBe(false);
  });

  it('total is prep+cook even when a stored total disagrees', () => {
    expect(recipeTotalMinutes(recipe({ totalTime: 99 }))).toBe(30);
  });

  it('adds prep and cook time', () => {
    expect(recipeTotalMinutes(recipe())).toBe(30);
    expect(recipeTotalMinutes(recipe({ prepTime: 0, cookTime: 0, totalTime: 45 }))).toBe(45);
  });

  it('matches meal type from tags, including snack/drink aliases', () => {
    expect(matchesMealType(recipe(), 'dinner')).toBe(true);
    expect(matchesMealType(recipe({ tags: ['snack'] }), 'snacks')).toBe(true);
    expect(matchesMealType(recipe({ tags: ['Drink'] }), 'drinks')).toBe(true);
    expect(matchesMealType(recipe(), 'breakfast')).toBe(false);
  });

  it('checks vegetarian/vegan from ingredients, eggplant is not egg', () => {
    const veg = recipe({ ingredients: [{ name: 'eggplant' }, { name: 'rice' }] });
    expect(matchesDietary(veg, 'vegetarian')).toBe(true);
    expect(matchesDietary(veg, 'vegan')).toBe(true);
    const chicken = recipe({ ingredients: [{ name: 'chicken breast' }] });
    expect(matchesDietary(chicken, 'vegetarian')).toBe(false);
    expect(matchesDietary(chicken, 'pescatarian')).toBe(false);
    const fish = recipe({ ingredients: [{ name: 'salmon' }] });
    expect(matchesDietary(fish, 'pescatarian')).toBe(true);
    expect(matchesDietary(fish, 'vegetarian')).toBe(false);
    const cheesy = recipe({ ingredients: [{ name: 'parmesan cheese' }] });
    expect(matchesDietary(cheesy, 'vegetarian')).toBe(true);
    expect(matchesDietary(cheesy, 'vegan')).toBe(false);
    expect(matchesDietary(cheesy, 'dairy-free')).toBe(false);
  });

  it('gluten-free checks ingredients; tag-only diets need the tag', () => {
    expect(matchesDietary(recipe({ ingredients: [{ name: 'pasta' }] }), 'gluten-free')).toBe(false);
    expect(matchesDietary(recipe(), 'gluten-free')).toBe(true);
    expect(matchesDietary(recipe(), 'keto')).toBe(false);
    expect(matchesDietary(recipe({ tags: ['keto'] }), 'keto')).toBe(true);
  });

  it('a dietary tag never overrides a conflicting ingredient; nut-free/meatless check ingredients', () => {
    const taggedChicken = recipe({
      tags: ['vegetarian', 'dinner'],
      ingredients: [{ name: 'chicken breast' }],
    });
    expect(matchesDietary(taggedChicken, 'vegetarian')).toBe(false);
    expect(matchesDietary(taggedChicken, 'meatless')).toBe(false);
    expect(
      matchesDietary(recipe({ ingredients: [{ name: 'salmon' }] }), 'meatless')
    ).toBe(false);
    expect(
      matchesDietary(recipe({ ingredients: [{ name: 'almond' }] }), 'nut-free')
    ).toBe(false);
    expect(
      matchesDietary(recipe({ ingredients: [{ name: 'tofu' }] }), 'nut-free')
    ).toBe(true);
  });

  it('allergen-free uses saved allergies', () => {
    const peanut = recipe({ ingredients: [{ name: 'peanut butter' }] });
    expect(hasNoSavedAllergen(peanut, ['peanuts'])).toBe(false);
    expect(hasNoSavedAllergen(peanut, ['soy'])).toBe(true);
    expect(hasNoSavedAllergen(peanut, [])).toBe(true);
  });

  it('combines client filters, including saved dietary preferences', () => {
    const quick = recipe({ prepTime: 5, cookTime: 10 });
    expect(matchesClientFilters(quick, { maxTotalMinutes: 15 })).toBe(true);
    expect(matchesClientFilters(quick, { maxTotalMinutes: 14 })).toBe(false);
    // Inclusive "up to 15" includes exactly 15; exclusive "under 15" does not.
    expect(
      matchesClientFilters(quick, { maxTotalMinutes: 15, maxTotalMinutesExclusive: true })
    ).toBe(false);
    expect(
      matchesClientFilters(quick, { maxTotalMinutes: 16, maxTotalMinutesExclusive: true })
    ).toBe(true);
    expect(
      matchesClientFilters(quick, {
        diet: 'saved',
        savedDietaryPreferences: ['vegetarian', 'gluten-free'],
      })
    ).toBe(true);
    expect(
      matchesClientFilters(recipe({ ingredients: [{ name: 'beef' }] }), {
        diet: 'saved',
        savedDietaryPreferences: ['vegetarian'],
      })
    ).toBe(false);
    expect(
      matchesClientFilters(quick, {
        allergenFreeOnly: true,
        savedAllergies: ['peanuts'],
      })
    ).toBe(true);
  });

  it('collects sorted unique cuisines and tags for the dropdowns', () => {
    const loaded = [
      { cuisine: 'Italian', tags: ['Dinner', 'quick'] },
      { cuisine: 'asian', tags: ['quick', 'vegan'] },
      { cuisine: 'italian', tags: [] },
      { cuisine: undefined, tags: undefined as unknown as string[] },
    ];
    expect(collectCuisines(loaded)).toEqual(['asian', 'Italian']);
    expect(collectTags(loaded)).toEqual(['dinner', 'quick', 'vegan']);
  });
});

describe('unitConversion', () => {
  beforeEach(() => localStorage.clear());

  it('converts metric to imperial', () => {
    expect(convertQuantity(200, 'g', 'imperial')).toEqual({ quantity: 7.1, unit: 'oz' });
    expect(convertQuantity(500, 'g', 'imperial')).toEqual({ quantity: 1.1, unit: 'lb' });
    expect(convertQuantity(250, 'ml', 'imperial')).toEqual({ quantity: 1.06, unit: 'cups' });
    expect(convertQuantity(15, 'ml', 'imperial')).toEqual({ quantity: 1, unit: 'tbsp' });
    expect(formatConvertedQuantity(500, 'ml', 'imperial')).toBe('2.1 cups');
  });

  it('converts imperial to metric', () => {
    expect(convertQuantity(1, 'cup', 'metric')).toEqual({ quantity: 235, unit: 'ml' });
    expect(convertQuantity(2, 'tbsp', 'metric')).toEqual({ quantity: 30, unit: 'ml' });
    expect(convertQuantity(4, 'oz', 'metric')).toEqual({ quantity: 115, unit: 'g' });
    expect(convertQuantity(1, 'lb', 'metric')).toEqual({ quantity: 455, unit: 'g' });
    expect(convertQuantity(3, 'lb', 'metric')).toEqual({ quantity: 1.36, unit: 'kg' });
  });

  it('keeps metric as metric and steps large amounts up', () => {
    expect(formatConvertedQuantity(200, 'g', 'metric')).toBe('200 g');
    expect(formatConvertedQuantity(1500, 'ml', 'metric')).toBe('1.5 l');
  });

  it('leaves counts and vague units alone', () => {
    expect(formatConvertedQuantity(4, 'pcs', 'imperial')).toBe('4 pcs');
    expect(formatConvertedQuantity(1, 'pinch', 'metric')).toBe('1 pinch');
    expect(formatConvertedQuantity(undefined, undefined, 'metric')).toBe('');
  });

  it('remembers the chosen system', () => {
    expect(loadUnitSystem()).toBe('metric');
    saveUnitSystem('imperial');
    expect(loadUnitSystem()).toBe('imperial');
  });
});

describe('recipeNotes', () => {
  beforeEach(() => localStorage.clear());

  it('saves a note per recipe and clears it when emptied', () => {
    expect(loadRecipeNote('r1')).toBe('');
    saveRecipeNote('r1', 'Less salt next time');
    saveRecipeNote('r2', 'Kids loved it');
    expect(loadRecipeNote('r1')).toBe('Less salt next time');
    expect(loadRecipeNote('r2')).toBe('Kids loved it');
    saveRecipeNote('r1', '  ');
    expect(loadRecipeNote('r1')).toBe('');
    expect(loadRecipeNote('r2')).toBe('Kids loved it');
  });

  it('survives broken stored data', () => {
    localStorage.setItem('mealmate.recipeNotes', 'not json');
    expect(loadRecipeNote('r1')).toBe('');
  });
});
