import { describe, it, expect, beforeEach } from 'vitest';
import {
  findPantryDuplicateGroups,
  freshPantryNames,
  mergeAllPantryDuplicates,
} from '@/lib/pantryItems';
import {
  buildGroceryTemplate,
  loadGroceryTemplate,
  missingTemplateItems,
  saveGroceryTemplate,
} from '@/lib/groceryTemplate';
import { effectivePortions } from '@/lib/mealPlanSlots';
import { cookedNutritionForRange } from '@/lib/cookedNutrition';
import { staticRateNote } from '@/lib/sustainability';
import {
  formatGroceryPriceIn,
  loadGroceryPriceCurrency,
  saveGroceryPriceCurrency,
} from '@/lib/groceryPrices';
import type { GroceryItem, MealPlanDay } from '@/types';

const grocery = (over: Partial<GroceryItem>): GroceryItem => ({
  _id: Math.random().toString(36),
  ingredient: 'rice',
  category: 'pantry',
  checked: false,
  ...over,
});

describe('pantry duplicate groups + merge', () => {
  it('groups same-name rows and merges mergeable ones only', () => {
    const items = [
      { ingredient: 'Rice', quantity: '1', unit: 'kg', expiresAt: '2027-01-01T00:00:00Z' },
      { ingredient: 'rice', quantity: '2', unit: 'KG', expiresAt: '2027-03-01T00:00:00Z' },
      { ingredient: 'milk', quantity: '1', unit: 'l' },
      { ingredient: 'Milk', quantity: '500', unit: 'ml' },
      { ingredient: 'eggs', quantity: '6', unit: 'pcs' },
    ];
    const groups = findPantryDuplicateGroups(items);
    expect(groups.map((g) => [g.ingredient, g.mergeable])).toEqual([
      ['milk', false],
      ['rice', true],
    ]);
    const { items: merged, mergedGroups } = mergeAllPantryDuplicates(items);
    expect(mergedGroups).toBe(1);
    expect(merged).toHaveLength(4);
    expect(merged.find((i) => i.ingredient.toLowerCase() === 'rice')).toMatchObject({
      quantity: '3',
      expiresAt: '2027-03-01T00:00:00Z',
    });
    // Mixed-unit milk rows are untouched, never guessed.
    expect(merged.filter((i) => i.ingredient.toLowerCase() === 'milk')).toHaveLength(2);
  });

  it('freshPantryNames excludes expired, keeps fresh row of same name once', () => {
    const now = Date.parse('2026-12-23T12:00:00Z');
    const names = freshPantryNames(
      [
        { ingredient: 'milk', expiresAt: '2026-12-20T00:00:00Z' },
        { ingredient: 'Milk', expiresAt: '2026-12-30T00:00:00Z' },
        { ingredient: 'eggs', expiresAt: '2026-12-01T00:00:00Z' },
        { ingredient: 'rice' },
      ],
      now
    );
    expect(names).toEqual(['Milk', 'rice']);
  });
});

describe('grocery template', () => {
  beforeEach(() => localStorage.clear());

  it('builds deduped, applies missing-only, round-trips per scope', () => {
    const template = buildGroceryTemplate([
      grocery({ ingredient: 'Rice', quantity: 1, unit: 'kg' }),
      grocery({ ingredient: 'rice', quantity: 2, unit: 'kg' }),
      grocery({ ingredient: 'eggs', quantity: 12, category: 'dairy' }),
    ]);
    expect(template.items.map((i) => i.ingredient)).toEqual(['rice', 'eggs']);
    expect(
      missingTemplateItems(template, [grocery({ ingredient: 'Eggs' })]).map(
        (i) => i.ingredient
      )
    ).toEqual(['rice']);
    expect(saveGroceryTemplate('user-1', template)).toBe(true);
    expect(loadGroceryTemplate('user-1')?.items).toHaveLength(2);
    expect(loadGroceryTemplate('user-2')).toBeNull();
    localStorage.setItem('mealmate.groceryTemplate.user-1', '{"bad":true}');
    expect(loadGroceryTemplate('user-1')).toBeNull();
  });
});

describe('household size default portions', () => {
  const day = {
    day: 'Monday',
    breakfast: [],
    lunch: [],
    dinner: [],
    drinks: [],
    snacks: [],
    portions: { dinner: { r1: 6 } },
  } as MealPlanDay;
  const recipe = { id: 'r1', servings: 4 } as never;

  it('explicit > household > recipe servings; invalid household ignored', () => {
    expect(effectivePortions(day, 'dinner', recipe, 2)).toBe(6);
    expect(effectivePortions(day, 'lunch', recipe, 2)).toBe(2);
    expect(effectivePortions(day, 'lunch', recipe)).toBe(4);
    expect(effectivePortions(day, 'lunch', recipe, 99)).toBe(4);
    expect(effectivePortions(day, 'lunch', recipe, null)).toBe(4);
  });
});

describe('cooked vs planned nutrition', () => {
  it('sums snapshot x servings in range; missing snapshot is incomplete', () => {
    const summary = cookedNutritionForRange(
      [
        {
          recipeId: 'a', recipeTitle: 'Soup', cookedAt: '2026-12-23T18:00:00Z',
          servingsCooked: 2,
          nutritionPerServing: { calories: 300, protein: 10, carbs: 40, fat: 8 },
        },
        { recipeId: 'b', recipeTitle: 'Old entry', cookedAt: '2026-12-24T18:00:00Z', servingsCooked: 3 },
        {
          recipeId: 'c', recipeTitle: 'Outside', cookedAt: '2026-12-31T18:00:00Z',
          servingsCooked: 1,
          nutritionPerServing: { calories: 999, protein: 1, carbs: 1, fat: 1 },
        },
      ],
      '2026-12-23',
      '2026-12-30'
    );
    expect(summary.mealsCooked).toBe(2);
    expect(summary.servingsCooked).toBe(5);
    expect(summary.mealsMissingNutrition).toBe(1);
    expect(summary.total).toEqual({ calories: 600, protein: 20, carbs: 80, fat: 16 });
  });
});

describe('regional pricing labels', () => {
  beforeEach(() => localStorage.clear());

  it('converted costs say they are not regional estimates', () => {
    expect(staticRateNote('USD')).toContain('approximate US prices');
    expect(staticRateNote('NPR')).toContain('not a Nepal price estimate');
    expect(staticRateNote('EUR')).toContain('not a European price estimate');
  });

  it('grocery price currency is per list and only relabels', () => {
    saveGroceryPriceCurrency('list-1', 'NPR');
    expect(loadGroceryPriceCurrency('list-1')).toBe('NPR');
    expect(loadGroceryPriceCurrency('list-2')).toBe('USD');
    expect(formatGroceryPriceIn(12.5, 'NPR')).toBe('Rs 12.50');
    expect(formatGroceryPriceIn(12.5, 'EUR')).toBe('€12.50');
  });
});
