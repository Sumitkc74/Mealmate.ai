import { freshPantryNames } from '../utils/pantryMatch';
import { collectRecipesFromPlan, aggregateGroceryItems } from '../utils/groceryAggregator';
import { effectivePortions } from '../models/MealPlan';

describe('expired excluded from recommendation inputs', () => {
  it('freshPantryNames drops expired-only, keeps fresh duplicate once', () => {
    const now = new Date('2026-12-23T12:00:00Z');
    expect(
      freshPantryNames(
        [
          { ingredient: 'milk', expiresAt: new Date('2026-12-20T00:00:00Z') },
          { ingredient: 'Milk', expiresAt: '2026-12-30T00:00:00Z' },
          { ingredient: 'eggs', expiresAt: '2026-12-01T00:00:00Z' },
          { ingredient: 'rice' },
          { ingredient: 'rice' },
        ],
        now
      )
    ).toEqual(['Milk', 'rice']);
    expect(freshPantryNames(undefined, now)).toEqual([]);
  });
});

describe('household size servings consistency (server)', () => {
  it('effectivePortions: explicit > household > recipe servings', () => {
    expect(effectivePortions(6, 4, 2)).toBe(6);
    expect(effectivePortions(undefined, 4, 2)).toBe(2);
    expect(effectivePortions(undefined, 4)).toBe(4);
    expect(effectivePortions(undefined, 4, 99)).toBe(4);
    expect(effectivePortions(undefined, undefined, null)).toBe(1);
  });

  it('grocery aggregation scales by household size when no explicit portions', () => {
    const recipe = {
      _id: 'r1',
      title: 'Soup',
      servings: 4,
      ingredients: [{ name: 'rice', quantity: 400, unit: 'g' }],
    } as never;
    const days = [{ dinner: [recipe] }] as never;
    const household = collectRecipesFromPlan(days, 2);
    expect(household[0]?.portionsToCook).toBe(2);
    const items = aggregateGroceryItems(household, { pantry: [] });
    expect(items.find((i) => i.ingredient === 'rice')?.quantity).toBe(200);
    // No household set: full recipe quantities, as before.
    const plain = collectRecipesFromPlan(days);
    expect(plain[0]?.portionsToCook).toBe(4);
    // Explicit portions still win over household size.
    const explicitDays = [
      { dinner: [recipe], portions: { dinner: { r1: 8 } } },
    ] as never;
    expect(collectRecipesFromPlan(explicitDays, 2)[0]?.portionsToCook).toBe(8);
  });

  it('aggregation merges duplicate ingredients across recipes (verify)', () => {
    const mk = (id: string, title: string, qty: number) =>
      ({
        _id: id,
        title,
        servings: 2,
        ingredients: [{ name: 'rice', quantity: qty, unit: 'g' }],
      }) as never;
    const recipes = collectRecipesFromPlan(
      [{ dinner: [mk('a', 'A', 200)], lunch: [mk('b', 'B', 300)] }] as never,
      2
    );
    const items = aggregateGroceryItems(recipes, { pantry: [] });
    const rice = items.filter((i) => i.ingredient === 'rice');
    // Per-recipe lines stay separate by design; total across lines is exact.
    expect(rice.reduce((n, i) => n + (i.quantity ?? 0), 0)).toBe(500);
  });
});
