import {
  aggregateGroceryItems,
  categorize,
  mergeRegeneratedItems,
  normalizeUnit,
  planPantryTransfer,
} from '../utils/groceryAggregator';
import type { IGroceryItem } from '../models/GroceryList';

describe('groceryAggregator', () => {
  it('categorizes ingredients correctly', () => {
    expect(categorize('Chicken breast')).toBe('meat');
    expect(categorize('Whole milk')).toBe('dairy');
    expect(categorize('Cherry tomato')).toBe('produce');
    expect(categorize('Spaghetti')).toBe('pantry');
    expect(categorize('Salmon fillet')).toBe('seafood');
    expect(categorize('Some weird thing')).toBe('other');
  });

  it('merges duplicate ingredients with compatible units', () => {
    const recipes = [
      {
        title: 'Soup',
        ingredients: [
          { name: 'Tomato', quantity: 2, unit: 'cup' },
          { name: 'tomato', quantity: 1, unit: 'cup' },
        ],
      },
    ];
    const out = aggregateGroceryItems(recipes);
    const tomato = out.find((i) => i.ingredient === 'tomato');
    expect(tomato).toBeDefined();
    // 2 cups + 1 cup -> normalized to ml: 3*240 = 720
    expect(tomato?.quantity).toBe(720);
    expect(tomato?.unit).toBe('ml');
  });

  it('merges mismatched units within one recipe, keeping both amounts in sources', () => {
    const recipes = [
      {
        title: 'Thukpa',
        ingredients: [
          { name: 'Garlic', quantity: 4, unit: 'cloves' },
          { name: 'garlic', quantity: 1, unit: 'tsp' },
        ],
      },
    ];
    const out = aggregateGroceryItems(recipes);
    const garlic = out.filter((i) => i.ingredient === 'garlic');
    expect(garlic).toHaveLength(1);
    // Primary is NOT the largest raw number: 5 ml must not outrank
    // 4 cloves. Both amounts stay in portionAmounts/sources.
    expect(garlic[0]?.quantity).toBe(4);
    expect(garlic[0]?.unit).toBe('cloves');
    expect(garlic[0]?.portionAmounts).toEqual(
      expect.arrayContaining([
        { quantity: 4, unit: 'cloves' },
        { quantity: 5, unit: 'ml' },
      ])
    );
    expect(garlic[0]?.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: 'Thukpa', quantity: 4, unit: 'cloves' }),
        expect.objectContaining({ title: 'Thukpa', quantity: 5, unit: 'ml' }),
      ])
    );
  });

  it('merges plural and descriptor variants within the same recipe', () => {
    const recipes = [
      {
        title: 'A',
        ingredients: [
          { name: 'Onions', quantity: 2, unit: 'pcs' },
          { name: 'fresh cilantro', quantity: 1, unit: 'bunch' },
          { name: 'boneless skinless chicken breast', quantity: 500, unit: 'g' },
        ],
      },
      {
        title: 'A',
        ingredients: [
          { name: 'onion', quantity: 1, unit: 'pcs' },
          { name: 'Cilantro', quantity: 20, unit: 'g' },
          { name: 'Chicken', quantity: 300, unit: 'g' },
        ],
      },
    ];
    const out = aggregateGroceryItems(recipes);
    expect(out.filter((i) => i.ingredient === 'onion')).toHaveLength(1);
    expect(out.find((i) => i.ingredient === 'onion')?.quantity).toBe(3);
    expect(out.filter((i) => i.ingredient === 'cilantro')).toHaveLength(1);
    const chicken = out.filter((i) => i.ingredient === 'chicken');
    expect(chicken).toHaveLength(1);
    expect(chicken[0]?.quantity).toBe(800);
  });

  it('keeps the same ingredient separate for each recipe', () => {
    const recipes = [
      { title: 'Thukpa', ingredients: [{ name: 'Chicken', quantity: 300, unit: 'g' }] },
      { title: 'Momo', ingredients: [{ name: 'chicken breast', quantity: 500, unit: 'g' }] },
      { title: 'Thukpa', ingredients: [{ name: 'chicken', quantity: 200, unit: 'g' }] },
    ];
    const out = aggregateGroceryItems(recipes);
    const chicken = out.filter((i) => i.ingredient === 'chicken');
    expect(chicken).toHaveLength(2);
    const byRecipe = Object.fromEntries(
      chicken.map((i) => [i.sources?.[0]?.title, i.quantity])
    );
    // Thukpa slots merge (300 + 200); Momo stays its own line.
    expect(byRecipe).toEqual({ Thukpa: 500, Momo: 500 });
    const thukpa = chicken.find((i) => i.sources?.[0]?.title === 'Thukpa');
    const momo = chicken.find((i) => i.sources?.[0]?.title === 'Momo');
    // Planned twice => 2 portions, quantity already scaled, per-portion 250g.
    expect(thukpa?.portions).toBe(2);
    expect(thukpa?.portionAmounts).toEqual([{ quantity: 250, unit: 'g' }]);
    expect(momo?.portions).toBe(1);
    expect(chicken.every((i) => i.sources?.every((src) => src.title === i.sources?.[0]?.title))).toBe(true);
  });

  it('does not merge distinct foods', () => {
    const recipes = [
      {
        title: 'A',
        ingredients: [
          { name: 'Milk', quantity: 500, unit: 'ml' },
          { name: 'Coconut milk', quantity: 400, unit: 'ml' },
          { name: 'Onion', quantity: 1, unit: 'pcs' },
          { name: 'Green onions', quantity: 3, unit: 'pcs' },
          { name: 'Flour', quantity: 200, unit: 'g' },
          { name: 'Almond flour', quantity: 100, unit: 'g' },
        ],
      },
    ];
    const out = aggregateGroceryItems(recipes);
    expect(out.map((i) => i.ingredient).sort()).toEqual([
      'almond flour',
      'coconut milk',
      'flour',
      'green onion',
      'milk',
      'onion',
    ]);
  });

  it('marks pantry items inPantry (canonical match) instead of dropping them', () => {
    const recipes = [
      { title: 'A', ingredients: [{ name: 'Fresh onions', quantity: 2, unit: 'pcs' }] },
    ];
    const out = aggregateGroceryItems(recipes, { pantry: [{ ingredient: 'onion' }] });
    expect(out).toHaveLength(1);
    expect(out[0]?.inPantry).toBe(true);
  });

  it('keeps pantry items on the list, marked, so a recipe never vanishes', () => {
    const recipes = [
      { ingredients: [{ name: 'Salt', quantity: 5, unit: 'g' }, { name: 'Garlic', quantity: 2 }] },
    ];
    const out = aggregateGroceryItems(recipes, { pantry: [{ ingredient: 'salt' }] });
    expect(out.find((i) => i.ingredient === 'salt')?.inPantry).toBe(true);
    expect(out.find((i) => i.ingredient === 'garlic')?.inPantry).toBe(false);
  });

  it('sorts by category then alphabetical', () => {
    const recipes = [
      {
        ingredients: [
          { name: 'Onion' }, // produce
          { name: 'Chicken' }, // meat
          { name: 'Apple' }, // produce
        ],
      },
    ];
    const out = aggregateGroceryItems(recipes);
    expect(out.map((i) => i.ingredient)).toEqual(['chicken', 'apple', 'onion']);
  });

  it('normalizes tablespoon/liter/pound/fl oz/clove aliases', () => {
    expect(normalizeUnit(2, 'tablespoons')).toEqual({ quantity: 30, unit: 'ml' });
    expect(normalizeUnit(1, 'liters')).toEqual({ quantity: 1000, unit: 'ml' });
    expect(normalizeUnit(1, 'pounds')?.unit).toBe('g');
    expect(normalizeUnit(1, 'pounds')?.quantity).toBeCloseTo(453.592);
    expect(normalizeUnit(8, 'fl oz')?.quantity).toBeCloseTo(236.588);
    expect(normalizeUnit(3, 'clove')).toEqual({ quantity: 3, unit: 'cloves' });
    const out = aggregateGroceryItems([
      {
        title: 'A',
        ingredients: [
          { name: 'Garlic', quantity: 2, unit: 'clove' },
          { name: 'garlic', quantity: 3, unit: 'cloves' },
          { name: 'Milk', quantity: 1, unit: 'liters' },
          { name: 'milk', quantity: 500, unit: 'ml' },
        ],
      },
    ]);
    expect(out.find((i) => i.ingredient === 'garlic')?.quantity).toBe(5);
    expect(out.find((i) => i.ingredient === 'milk')?.quantity).toBe(1500);
  });

  it('pantry badge is quantity/expiry-aware and allocated across recipes', () => {
    const recipes = [
      { title: 'A', ingredients: [{ name: 'Chicken', quantity: 80, unit: 'g' }] },
      { title: 'B', ingredients: [{ name: 'Chicken', quantity: 80, unit: 'g' }] },
      { title: 'C', ingredients: [{ name: 'Milk', quantity: 500, unit: 'ml' }] },
      { title: 'D', ingredients: [{ name: 'Egg', quantity: 6, unit: 'pcs' }] },
    ];
    const out = aggregateGroceryItems(recipes, {
      pantry: [
        // 100 g covers the first 80 g line only, not both.
        { ingredient: 'chicken', quantity: '100', unit: 'g' },
        // Expired stock never counts.
        {
          ingredient: 'milk',
          quantity: '1000',
          unit: 'ml',
          expiresAt: new Date(Date.now() - 1000),
        },
        // Clearly insufficient.
        { ingredient: 'egg', quantity: '2', unit: 'pcs' },
      ],
    });
    const chickens = out.filter((i) => i.ingredient === 'chicken');
    expect(chickens.map((i) => i.inPantry)).toEqual([true, false]);
    expect(chickens[1]?.pantryStatus).toBe('insufficient');
    const milk = out.find((i) => i.ingredient === 'milk');
    expect(milk?.inPantry).toBe(false);
    expect(milk?.pantryStatus).toBe('expired');
    const egg = out.find((i) => i.ingredient === 'egg');
    expect(egg?.inPantry).toBe(false);
    expect(egg?.pantryStatus).toBe('insufficient');
  });

  it('unknown pantry quantity still counts as in pantry', () => {
    const out = aggregateGroceryItems(
      [{ title: 'A', ingredients: [{ name: 'Rice', quantity: 500, unit: 'g' }] }],
      { pantry: [{ ingredient: 'rice' }] }
    );
    expect(out[0]?.inPantry).toBe(true);
    expect(out[0]?.plannedPortions).toBe(1);
    expect(out[0]?.manualExtraPortions).toBe(0);
  });
});

describe('mergeRegeneratedItems', () => {
  const fresh = (portions: number, title = 'Thukpa', recipe?: string): IGroceryItem[] => [
    {
      ingredient: 'chicken',
      category: 'meat',
      checked: false,
      quantity: 300 * portions,
      unit: 'g',
      portions,
      plannedPortions: portions,
      manualExtraPortions: 0,
      portionAmounts: [{ quantity: 300, unit: 'g' }],
      sources: [
        {
          title,
          quantity: 300 * portions,
          unit: 'g',
          recipe: recipe as never,
        },
      ],
    },
  ];

  it('planned count wins: regeneration can shrink portions', () => {
    const previous: IGroceryItem[] = [
      { ...fresh(3)[0]!, checked: true },
    ];
    const merged = mergeRegeneratedItems(fresh(1), previous, []);
    expect(merged[0]?.portions).toBe(1);
    expect(merged[0]?.quantity).toBe(300);
    // Portions changed, so the stale checked tick does not spread.
    expect(merged[0]?.checked).toBe(false);
  });

  it('tracked manual extras survive; checked carries only when unchanged', () => {
    const previous: IGroceryItem[] = [
      {
        ...fresh(2)[0]!,
        portions: 3,
        plannedPortions: 2,
        manualExtraPortions: 1,
        quantity: 900,
        checked: true,
      },
    ];
    const merged = mergeRegeneratedItems(fresh(2), previous, []);
    expect(merged[0]?.portions).toBe(3);
    expect(merged[0]?.quantity).toBe(900);
    expect(merged[0]?.checked).toBe(true);
    // Same manual extra, but the plan grows: total changes -> unchecked.
    const grown = mergeRegeneratedItems(fresh(3), previous, []);
    expect(grown[0]?.portions).toBe(4);
    expect(grown[0]?.checked).toBe(false);
  });

  it('matches by recipe id even when the title changed', () => {
    const id = '507f191e810c19729de860ea';
    const previous: IGroceryItem[] = [
      { ...fresh(1, 'Old Name', id)[0]!, checked: true, manualExtraPortions: 1, portions: 2, quantity: 600 },
    ];
    const merged = mergeRegeneratedItems(fresh(1, 'New Name', id), previous, []);
    expect(merged[0]?.portions).toBe(2);
    expect(merged[0]?.checked).toBe(true);
  });

  it('preserves separate manual lines and refreshes their pantry badge', () => {
    const previous: IGroceryItem[] = [
      { ingredient: 'coffee', category: 'beverages', checked: false, quantity: 200, unit: 'g', portions: 1, portionAmounts: [{ quantity: 200, unit: 'g' }] },
      { ingredient: 'coffee', category: 'beverages', checked: false, quantity: 100, unit: 'g', portions: 1, portionAmounts: [{ quantity: 100, unit: 'g' }] },
    ];
    const merged = mergeRegeneratedItems([], previous, [
      { ingredient: 'coffee', quantity: '250', unit: 'g' },
    ]);
    expect(merged).toHaveLength(2);
    // 250 g allocated in order: first line covered, second not enough.
    expect(merged.map((i) => i.inPantry)).toEqual([true, false]);
    expect(merged[1]?.pantryStatus).toBe('insufficient');
  });
});

describe('planPantryTransfer', () => {
  it('transfers all portionAmounts, merges pantry entries, skips covered lines', () => {
    const items: IGroceryItem[] = [
      {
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
        ingredient: 'rice',
        category: 'pantry',
        checked: true,
        quantity: 500,
        unit: 'g',
        portions: 1,
        portionAmounts: [{ quantity: 500, unit: 'g' }],
      },
    ];
    const plan = planPantryTransfer(
      items,
      [
        { ingredient: 'garlic', quantity: '2', unit: 'cloves' },
        // Rice already covered: checked line must not re-transfer.
        { ingredient: 'rice', quantity: '1000', unit: 'g' },
      ],
      { produce: 5, pantry: 90 }
    );
    expect(plan.count).toBe(1);
    const garlicCloves = plan.pantry.filter(
      (p) => p.ingredient === 'garlic' && p.unit === 'cloves'
    );
    expect(garlicCloves).toHaveLength(1);
    expect(garlicCloves[0]?.quantity).toBe('10'); // 2 existing + 8 transferred
    // Secondary unit transferred too.
    expect(
      plan.pantry.find((p) => p.ingredient === 'garlic' && p.unit === 'ml')?.quantity
    ).toBe('10');
    // Rice entry untouched, rice line stays on the list.
    expect(plan.pantry.find((p) => p.ingredient === 'rice')?.quantity).toBe('1000');
    expect(plan.remaining.map((i) => i.ingredient)).toEqual(['rice']);
  });
});
