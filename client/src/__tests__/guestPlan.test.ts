import { describe, it, expect } from 'vitest';
import {
  aggregateGuestGrocery,
  applyPortionsToItem,
  categorizeIngredient,
  computeGuestWeeklyNutrition,
  collectPlanRecipes,
  filterAllergyConflictRecipes,
  findGuestRecipeAllergyConflict,
  mergeRegeneratedGroceryItems,
  normalizeUnit,
  parsePantryQuantity,
  planGuestPantryTransfer,
} from '@/lib/guestPlan';
import type { GroceryItem } from '@/types';
import { emptyGuestPlan } from '@/stores/guestStore';
import type { MealPlan, PantryItem, Recipe } from '@/types';

function makeRecipe(overrides: Partial<Recipe> & { title: string }): Recipe {
  return {
    id: `r-${overrides.title}`,
    slug: overrides.title.toLowerCase().replace(/\s+/g, '-'),
    ingredients: [],
    instructions: [],
    prepTime: 10,
    cookTime: 20,
    servings: 2,
    tags: [],
    difficulty: 'easy',
    ...overrides,
  };
}

const soup = makeRecipe({
  title: 'Tomato Soup',
  ingredients: [
    { name: 'Tomato', quantity: 500, unit: 'g' },
    { name: 'Onion', quantity: 1, unit: 'pcs' },
    { name: 'Olive Oil', quantity: 2, unit: 'tbsp' },
  ],
  nutrition: { calories: 120, protein: 3, carbs: 15, fat: 4 },
});

const pasta = makeRecipe({
  title: 'Pasta',
  ingredients: [
    { name: 'Tomato', quantity: 200, unit: 'g' },
    { name: 'Pasta', quantity: 250, unit: 'g' },
  ],
  nutrition: { calories: 400, protein: 12, carbs: 60, fat: 8 },
});

function makePlan(): MealPlan {
  const plan = emptyGuestPlan('2026-11-23');
  const monday = plan.days.find((d) => d.day === 'Monday')!;
  monday.lunch = [soup];
  monday.dinner = [pasta];
  const tuesday = plan.days.find((d) => d.day === 'Tuesday')!;
  tuesday.lunch = [soup];
  return plan;
}

describe('guestPlan helpers', () => {
  it('puts firm, extra-firm and silken tofu with dairy, not produce', () => {
    // No protein/fridge category exists, so tofu sits with dairy
    // (refrigerated aisle) — including the named firmness phrases,
    // even alongside a produce word.
    expect(categorizeIngredient('Firm tofu')).toBe('dairy');
    expect(categorizeIngredient('Extra-firm tofu')).toBe('dairy');
    expect(categorizeIngredient('Silken tofu')).toBe('dairy');
    expect(categorizeIngredient('Ginger silken tofu')).toBe('dairy');
    expect(categorizeIngredient('Tofu')).toBe('dairy');
  });

  it('collects the recipes assigned across all slots', () => {
    const recipes = collectPlanRecipes(makePlan());
    expect(recipes.map((r) => r.title)).toEqual(['Tomato Soup', 'Pasta', 'Tomato Soup']);
  });

  it('aggregates ingredients, normalises units, and marks pantry items', () => {
    const pantry: PantryItem[] = [{ ingredient: 'onion', category: 'produce' }];
    const items = aggregateGuestGrocery(makePlan(), pantry);
    // Tomato stays separate per recipe: Soup 500g x2 slots = 1000g,
    // Pasta 200g on its own line.
    const tomatoes = items.filter((i) => i.ingredient === 'tomato');
    expect(tomatoes).toHaveLength(2);
    const byRecipe = Object.fromEntries(
      tomatoes.map((i) => [i.sources?.[0]?.title, i.quantity])
    );
    expect(byRecipe).toEqual({ 'Tomato Soup': 1000, Pasta: 200 });
    // Soup planned twice => 2 portions; pasta once => 1.
    expect(
      Object.fromEntries(tomatoes.map((i) => [i.sources?.[0]?.title, i.portions]))
    ).toEqual({ 'Tomato Soup': 2, Pasta: 1 });
    expect(tomatoes.every((i) => i.unit === 'g')).toBe(true);
    // Onion is already in the pantry: kept on the list, marked inPantry
    // (dropping it made whole recipes silently vanish).
    const onion = items.find((i) => i.ingredient === 'onion');
    expect(onion?.inPantry).toBe(true);
    expect(items.filter((i) => i.inPantry).map((i) => i.ingredient)).toEqual(['onion']);
    // 2 tbsp olive oil, in two slots (Mon + Tue lunch) = 4 tbsp = 60 ml.
    const oil = items.find((i) => i.ingredient === 'olive oil');
    expect(oil?.quantity).toBe(60);
    expect(oil?.unit).toBe('ml');
    expect(items.every((i) => !i.checked)).toBe(true);
  });

  it('merges variants within a recipe but keeps recipes separate', () => {
    const thukpa = makeRecipe({
      title: 'Thukpa',
      ingredients: [
        { name: 'Chicken', quantity: 300, unit: 'g' },
        { name: 'fresh onions', quantity: 2, unit: 'pcs' },
        { name: 'Garlic', quantity: 4, unit: 'cloves' },
        { name: 'garlic', quantity: 1, unit: 'tsp' },
      ],
    });
    const momo = makeRecipe({
      title: 'Momo',
      ingredients: [
        { name: 'chicken breast', quantity: 500, unit: 'g' },
        { name: 'Coconut milk', quantity: 400, unit: 'ml' },
        { name: 'Milk', quantity: 200, unit: 'ml' },
      ],
    });
    const plan = emptyGuestPlan('2026-11-23');
    const monday = plan.days.find((d) => d.day === 'Monday')!;
    monday.lunch = [thukpa];
    monday.dinner = [momo];
    const items = aggregateGuestGrocery(plan, []);
    const chicken = items.filter((i) => i.ingredient === 'chicken');
    expect(chicken).toHaveLength(2);
    expect(
      Object.fromEntries(chicken.map((i) => [i.sources?.[0]?.title, i.quantity]))
    ).toEqual({ Thukpa: 300, Momo: 500 });
    expect(items.filter((i) => i.ingredient === 'onion')).toHaveLength(1);
    const garlic = items.filter((i) => i.ingredient === 'garlic');
    expect(garlic).toHaveLength(1);
    expect(garlic[0]?.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: 'Thukpa', quantity: 4, unit: 'cloves' }),
        expect.objectContaining({ title: 'Thukpa', quantity: 5, unit: 'ml' }),
      ])
    );
    expect(items.some((i) => i.ingredient === 'coconut milk')).toBe(true);
    expect(items.some((i) => i.ingredient === 'milk')).toBe(true);
  });

  it('mergeRegeneratedGroceryItems keeps checked per recipe and manual items', () => {
    const fresh = [
      { _id: '1', ingredient: 'chicken', category: 'meat' as const, checked: false, sources: [{ title: 'Thukpa' }] },
      { _id: '2', ingredient: 'chicken', category: 'meat' as const, checked: false, sources: [{ title: 'Momo' }] },
    ];
    const previous = [
      { _id: 'a', ingredient: 'chicken', category: 'meat' as const, checked: true, sources: [{ title: 'Thukpa' }] },
      { _id: 'b', ingredient: 'coffee', category: 'beverages' as const, checked: false },
    ];
    const merged = mergeRegeneratedGroceryItems(fresh, previous, []);
    expect(merged.find((i) => i.sources?.[0]?.title === 'Thukpa')?.checked).toBe(true);
    expect(merged.find((i) => i.sources?.[0]?.title === 'Momo')?.checked).toBe(false);
    expect(merged.some((i) => i.ingredient === 'coffee')).toBe(true);
  });

  it('normalizes tablespoon/liter/pound/fl oz/clove aliases', () => {
    expect(normalizeUnit(2, 'tablespoons')).toEqual({ quantity: 30, unit: 'ml' });
    expect(normalizeUnit(1, 'liters')).toEqual({ quantity: 1000, unit: 'ml' });
    expect(normalizeUnit(1, 'pounds')?.quantity).toBeCloseTo(453.592);
    expect(normalizeUnit(8, 'fl oz')?.quantity).toBeCloseTo(236.588);
    expect(normalizeUnit(3, 'clove')).toEqual({ quantity: 3, unit: 'cloves' });
  });

  it('pantry badge is quantity/expiry-aware; chips merge; no rounding drift', () => {
    const recipe = makeRecipe({
      title: 'Stew',
      ingredients: [
        { name: 'Chicken', quantity: 500, unit: 'g' },
        { name: 'Milk', quantity: 500, unit: 'ml' },
        { name: 'Saffron', quantity: 0.04, unit: 'g' },
        { name: 'saffron', quantity: 0.04, unit: 'g' },
        { name: 'Garlic', quantity: 4, unit: 'cloves' },
        { name: 'garlic', quantity: 1, unit: 'tsp' },
      ],
    });
    const plan = emptyGuestPlan('2026-11-23');
    plan.days.find((d) => d.day === 'Monday')!.lunch = [recipe];
    plan.days.find((d) => d.day === 'Tuesday')!.lunch = [recipe];
    const items = aggregateGuestGrocery(plan, [
      { ingredient: 'chicken', quantity: '100', unit: 'g' },
      {
        ingredient: 'milk',
        quantity: '2000',
        unit: 'ml',
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      },
    ]);
    const chicken = items.find((i) => i.ingredient === 'chicken');
    expect(chicken?.inPantry).toBe(false);
    expect(chicken?.pantryStatus).toBe('insufficient');
    const milk = items.find((i) => i.ingredient === 'milk');
    expect(milk?.inPantry).toBe(false);
    expect(milk?.pantryStatus).toBe('expired');
    // 0.04 x4 additions accumulate exactly, not rounded away per step.
    expect(items.find((i) => i.ingredient === 'saffron')?.quantity).toBeCloseTo(0.16);
    // Same recipe+unit contributions merge into one chip per unit.
    const garlic = items.find((i) => i.ingredient === 'garlic');
    expect(garlic?.sources).toHaveLength(2);
    expect(garlic?.quantity).toBe(8);
    expect(garlic?.unit).toBe('cloves');
  });

  it('regen: planned wins, manual extra survives, checked only when unchanged, id identity', () => {
    const fresh = (portions: number, title = 'Thukpa'): GroceryItem[] => [
      {
        _id: 'f',
        ingredient: 'chicken',
        category: 'meat',
        checked: false,
        quantity: 300 * portions,
        unit: 'g',
        portions,
        plannedPortions: portions,
        manualExtraPortions: 0,
        portionAmounts: [{ quantity: 300, unit: 'g' }],
        sources: [{ recipe: 'r1', title, quantity: 300 * portions, unit: 'g' }],
      },
    ];
    const previous: GroceryItem[] = [
      {
        ...fresh(2, 'Old Name')[0]!,
        _id: 'p',
        portions: 3,
        manualExtraPortions: 1,
        quantity: 900,
        checked: true,
      },
      { _id: 'm1', ingredient: 'coffee', category: 'beverages', checked: false, quantity: 200, unit: 'g', portions: 1, portionAmounts: [{ quantity: 200, unit: 'g' }] },
      { _id: 'm2', ingredient: 'coffee', category: 'beverages', checked: false, quantity: 100, unit: 'g', portions: 1, portionAmounts: [{ quantity: 100, unit: 'g' }] },
    ];
    const merged = mergeRegeneratedGroceryItems(fresh(2), previous, [
      { ingredient: 'coffee', quantity: '250', unit: 'g' },
    ]);
    // Renamed recipe still matches by id; manual extra preserved.
    expect(merged[0]?.portions).toBe(3);
    expect(merged[0]?.checked).toBe(true);
    // Separate manual lines preserved, badges allocated in order.
    const coffees = merged.filter((i) => i.ingredient === 'coffee');
    expect(coffees.map((i) => i.inPantry)).toEqual([true, false]);
    // Shrinking plan shrinks the line and unchecks it.
    const shrunk = mergeRegeneratedGroceryItems(fresh(1), previous, []);
    expect(shrunk[0]?.portions).toBe(2); // 1 planned + 1 manual extra
    expect(shrunk[0]?.checked).toBe(false);
  });

  it('applyPortionsToItem tracks manual extra, unchecks, floors at planned', () => {
    const item: GroceryItem = {
      _id: 'i',
      ingredient: 'chicken',
      category: 'meat',
      checked: true,
      quantity: 600,
      unit: 'g',
      portions: 2,
      plannedPortions: 2,
      manualExtraPortions: 0,
      portionAmounts: [{ quantity: 300, unit: 'g' }],
      sources: [{ recipe: 'r1', title: 'Thukpa' }],
    };
    const added = applyPortionsToItem(item, 3);
    expect(added.manualExtraPortions).toBe(1);
    expect(added.quantity).toBe(900);
    expect(added.checked).toBe(false);
    const reset = applyPortionsToItem(added, 1);
    expect(reset.portions).toBe(2);
    expect(reset.manualExtraPortions).toBe(0);
  });

  it('guest transfer merges pantry entries, moves secondary units, skips covered', () => {
    const items: GroceryItem[] = [
      {
        _id: 'g',
        ingredient: 'garlic',
        category: 'produce',
        checked: true,
        quantity: 8,
        unit: 'cloves',
        portions: 2,
        portionAmounts: [
          { quantity: 4, unit: 'cloves' },
          { quantity: 5, unit: 'ml' },
        ],
      },
      {
        _id: 'r',
        ingredient: 'rice',
        category: 'pantry',
        checked: true,
        quantity: 500,
        unit: 'g',
        portions: 1,
        portionAmounts: [{ quantity: 500, unit: 'g' }],
      },
    ];
    const plan = planGuestPantryTransfer(items, [
      { ingredient: 'garlic', quantity: '2', unit: 'cloves' },
      { ingredient: 'rice', quantity: '1000', unit: 'g' },
    ]);
    expect(plan.count).toBe(1);
    expect(plan.pantry.find((p) => p.ingredient === 'garlic' && p.unit === 'cloves')?.quantity).toBe('10');
    expect(plan.pantry.find((p) => p.ingredient === 'garlic' && p.unit === 'ml')?.quantity).toBe('10');
    expect(plan.remaining.map((i) => i.ingredient)).toEqual(['rice']);
  });

  it('computes weekly nutrition from stored per-recipe values only', () => {
    const nutrition = computeGuestWeeklyNutrition(makePlan());
    // Per-serving x portions cooked (default = servings, 2 here):
    // Monday: (soup 120 + pasta 400) x 2 = 1040; Tuesday: soup 240.
    expect(nutrition.total.calories).toBe(1280);
    expect(nutrition.average.calories).toBeCloseTo(1280 / 7);
    expect(nutrition.total.protein).toBe((3 + 12 + 3) * 2);
    const monday = nutrition.days.find((d) => d.day === 'Monday');
    expect(monday?.nutrition.calories).toBe(1040);
    const wednesday = nutrition.days.find((d) => d.day === 'Wednesday');
    expect(wednesday?.nutrition.calories).toBe(0);
  });

  it('scales grocery quantities and nutrition by portions cooked', () => {
    const plan = makePlan();
    const monday = plan.days.find((d) => d.day === 'Monday')!;
    // Soup servings 2, cook 1 on Monday (half quantities/nutrition);
    // pasta default, Tuesday soup default.
    monday.portions = { lunch: { [soup.id]: 1 } };
    const items = aggregateGuestGrocery(plan, []);
    const soupTomato = items.find(
      (i) => i.ingredient === 'tomato' && i.sources?.[0]?.title === 'Tomato Soup'
    );
    // Monday 500g x 1/2 + Tuesday 500g x 2/2 = 750g, 2 occurrences.
    expect(soupTomato?.quantity).toBe(750);
    expect(soupTomato?.portions).toBe(2);
    const nutrition = computeGuestWeeklyNutrition(plan);
    // Monday soup 120x1 + pasta 400x2 = 920; Tuesday soup 120x2 = 240.
    expect(nutrition.total.calories).toBe(1160);
  });

  it('returns zero nutrition for an empty plan', () => {
    const nutrition = computeGuestWeeklyNutrition(emptyGuestPlan('2026-11-23'));
    expect(nutrition.total.calories).toBe(0);
    expect(nutrition.days).toHaveLength(7);
  });
});

describe('guest allergy filtering', () => {
  const pancakes = makeRecipe({
    title: 'Fluffy Pancakes',
    ingredients: [
      { name: 'flour', quantity: 200, unit: 'g' },
      { name: 'milk', quantity: 250, unit: 'ml' },
      { name: 'egg', quantity: 2, unit: 'pcs' },
      { name: 'butter', quantity: 50, unit: 'g' },
      { name: 'sugar', quantity: 30, unit: 'g' },
    ],
  });

  const stirFry = makeRecipe({
    title: 'Veggie Stir Fry',
    ingredients: [
      { name: 'rice', quantity: 200, unit: 'g' },
      { name: 'tomato', quantity: 2, unit: 'pcs' },
      { name: 'garlic', quantity: 3, unit: 'pcs' },
    ],
  });

  const coconutCurry = makeRecipe({
    title: 'Coconut Curry',
    ingredients: [
      { name: 'coconut milk', quantity: 400, unit: 'ml' },
      { name: 'rice', quantity: 200, unit: 'g' },
      { name: 'curry paste', quantity: 2, unit: 'tbsp' },
    ],
  });

  const soyMilkSmoothie = makeRecipe({
    title: 'Soy Milk Smoothie',
    ingredients: [
      { name: 'soy milk', quantity: 250, unit: 'ml' },
      { name: 'banana', quantity: 1, unit: 'pcs' },
    ],
  });

  it('excludes a milk/butter recipe for a guest dairy allergy and keeps a recipe with no conflict', () => {
    const safe = filterAllergyConflictRecipes(
      [pancakes, stirFry, coconutCurry],
      ['dairy']
    );
    expect(safe.map((r) => r.title)).toEqual(['Veggie Stir Fry', 'Coconut Curry']);
  });

  it('does NOT exclude a coconut-milk recipe for a guest dairy allergy', () => {
    const safe = filterAllergyConflictRecipes([coconutCurry], ['dairy']);
    expect(safe).toEqual([coconutCurry]);
    expect(findGuestRecipeAllergyConflict(coconutCurry, ['dairy'])).toBeNull();
  });

  it('still catches soy milk for a guest soy allergy', () => {
    const safe = filterAllergyConflictRecipes([soyMilkSmoothie, coconutCurry], ['soy']);
    expect(safe.map((r) => r.title)).toEqual(['Coconut Curry']);
  });

  it('names the conflicting ingredient and the saved allergy', () => {
    const conflict = findGuestRecipeAllergyConflict(pancakes, ['dairy']);
    expect(conflict).not.toBeNull();
    expect(conflict?.ingredient).toBe('milk');
    expect(conflict?.allergy).toBe('dairy');
    expect(findGuestRecipeAllergyConflict(stirFry, ['dairy'])).toBeNull();
  });

  it('returns the list unchanged when the guest saved no allergies', () => {
    const recipes = [pancakes, stirFry];
    expect(filterAllergyConflictRecipes(recipes, [])).toBe(recipes);
  });
});

describe('count-unit aliases and fraction parsing (server parity)', () => {
  it('folds count-unit spellings to one unit', () => {
    expect(normalizeUnit(1, 'bunch')).toEqual({ quantity: 1, unit: 'bunches' });
    expect(normalizeUnit(2, 'bunches')).toEqual({ quantity: 2, unit: 'bunches' });
    expect(normalizeUnit(1, 'can')).toEqual({ quantity: 1, unit: 'cans' });
    expect(normalizeUnit(1, 'box')).toEqual({ quantity: 1, unit: 'boxes' });
    expect(normalizeUnit(1, 'loaf')).toEqual({ quantity: 1, unit: 'loaves' });
    expect(normalizeUnit(3, 'count')).toEqual({ quantity: 3, unit: 'pcs' });
    expect(normalizeUnit(3, 'whole')).toEqual({ quantity: 3, unit: 'pcs' });
    expect(normalizeUnit(3, 'each')).toEqual({ quantity: 3, unit: 'pcs' });
    const plan = emptyGuestPlan('2026-11-30');
    plan.days[0]!.dinner = makeRecipe({
      title: 'A',
      ingredients: [
        { name: 'Cilantro', quantity: 1, unit: 'bunch' },
        { name: 'cilantro', quantity: 2, unit: 'bunches' },
      ],
    }) as never;
    const out = aggregateGuestGrocery(plan, []);
    expect(out[0]?.quantity).toBe(3);
    expect(out[0]?.unit).toBe('bunches');
  });

  it('parses fractions as fractions, not as their numerator', () => {
    expect(parsePantryQuantity('1/2')).toBe(0.5);
    expect(parsePantryQuantity('1 1/2')).toBe(1.5);
    expect(parsePantryQuantity('1/2 cup')).toBe(0.5);
    expect(parsePantryQuantity('½')).toBe(0.5);
    expect(parsePantryQuantity('1½')).toBe(1.5);
    expect(parsePantryQuantity('500g')).toBe(500);
    expect(parsePantryQuantity('1/0')).toBeNull();
    expect(parsePantryQuantity('some')).toBeNull();
    // Half a cup in the pantry covers a 100 ml need, not a 200 ml one.
    const planFor = (ml: number) => {
      const plan = emptyGuestPlan('2026-11-30');
      plan.days[0]!.dinner = makeRecipe({
        title: 'A',
        ingredients: [{ name: 'Milk', quantity: ml, unit: 'ml' }],
      }) as never;
      return plan;
    };
    const pantry = [{ ingredient: 'milk', quantity: '1/2', unit: 'cup' }];
    expect(aggregateGuestGrocery(planFor(100), pantry)[0]?.inPantry).toBe(true);
    expect(aggregateGuestGrocery(planFor(200), pantry)[0]?.inPantry).toBe(false);
  });
});

describe('grocery water and chili polish', () => {
  it('excludes plain water, keeps coconut water, names chilies chili', () => {
    const recipe = makeRecipe({
      title: 'Curry',
      ingredients: [
        { name: 'warm water', quantity: 500, unit: 'ml' },
        { name: 'Coconut water', quantity: 200, unit: 'ml' },
        { name: 'green chilies', quantity: 2, unit: 'pcs' },
      ],
    });
    const plan = emptyGuestPlan('2026-11-23');
    plan.days.find((d) => d.day === 'Monday')!.lunch = [recipe];
    const names = aggregateGuestGrocery(plan, []).map((i) => i.ingredient);
    expect(names).not.toContain('warm water');
    expect(names).toContain('coconut water');
    expect(names).toContain('green chili');
    expect(names).not.toContain('green chily');
  });
});
