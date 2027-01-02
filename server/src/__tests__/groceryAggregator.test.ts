import {
  aggregateGroceryItems,
  assessItemsPantry,
  categorize,
  mergeRegeneratedItems,
  normalizeUnit,
  parsePantryQuantity,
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
    // Expanded map, mirrored with the client: no protein/fridge
    // category exists, so tofu sits with dairy (refrigerated aisle).
    expect(categorize('Tofu')).toBe('dairy');
    expect(categorize('Firm tofu')).toBe('dairy');
    expect(categorize('Extra-firm tofu')).toBe('dairy');
    expect(categorize('Silken tofu')).toBe('dairy');
    expect(categorize('Ginger silken tofu')).toBe('dairy');
    expect(categorize('Quinoa')).toBe('pantry');
    expect(categorize('Frozen peas')).toBe('frozen');
    expect(categorize('Ice cream')).toBe('frozen');
    expect(categorize('Coconut milk')).toBe('pantry');
    expect(categorize('Eggplant')).toBe('produce');
    // Word matching: short keywords must not fire inside other words.
    expect(categorize('Champagne')).toBe('beverages');
    expect(categorize('Donut')).toBe('bakery');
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

describe('count-unit aliases and fraction parsing', () => {
  it('folds count-unit spellings to one unit', () => {
    expect(normalizeUnit(1, 'bunch')).toEqual({ quantity: 1, unit: 'bunches' });
    expect(normalizeUnit(2, 'bunches')).toEqual({ quantity: 2, unit: 'bunches' });
    expect(normalizeUnit(1, 'can')).toEqual({ quantity: 1, unit: 'cans' });
    expect(normalizeUnit(1, 'box')).toEqual({ quantity: 1, unit: 'boxes' });
    expect(normalizeUnit(1, 'loaf')).toEqual({ quantity: 1, unit: 'loaves' });
    expect(normalizeUnit(3, 'count')).toEqual({ quantity: 3, unit: 'pcs' });
    expect(normalizeUnit(3, 'whole')).toEqual({ quantity: 3, unit: 'pcs' });
    const out = aggregateGroceryItems([
      {
        title: 'A',
        ingredients: [
          { name: 'Cilantro', quantity: 1, unit: 'bunch' },
          { name: 'cilantro', quantity: 2, unit: 'bunches' },
        ],
      },
    ]);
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
    const covered = aggregateGroceryItems(
      [{ title: 'A', ingredients: [{ name: 'Milk', quantity: 100, unit: 'ml' }] }],
      { pantry: [{ ingredient: 'milk', quantity: '1/2', unit: 'cup' }] }
    );
    expect(covered[0]?.inPantry).toBe(true);
    const short = aggregateGroceryItems(
      [{ title: 'A', ingredients: [{ name: 'Milk', quantity: 200, unit: 'ml' }] }],
      { pantry: [{ ingredient: 'milk', quantity: '1/2', unit: 'cup' }] }
    );
    expect(short[0]?.inPantry).toBe(false);
  });
});

describe('planPantryTransfer expiry handling', () => {
  const now = new Date('2026-01-05T12:00:00.000Z');
  const milkLine: IGroceryItem[] = [
    {
      ingredient: 'milk',
      category: 'dairy',
      checked: true,
      quantity: 500,
      unit: 'ml',
      portions: 1,
      portionAmounts: [{ quantity: 500, unit: 'ml' }],
    },
  ];

  it('does not resurrect expired stock by merging fresh into it', () => {
    const plan = planPantryTransfer(
      milkLine,
      [
        {
          ingredient: 'milk',
          quantity: '1000',
          unit: 'ml',
          expiresAt: new Date('2026-01-01T00:00:00.000Z'),
        },
      ],
      { dairy: 7 },
      now
    );
    expect(plan.count).toBe(1);
    const milks = plan.pantry.filter((p) => p.ingredient === 'milk');
    expect(milks).toHaveLength(2);
    const expired = milks.find((p) => p.quantity === '1000');
    expect(expired?.expiresAt?.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    const fresh = milks.find((p) => p.quantity === '500');
    expect(fresh?.expiresAt?.getTime()).toBeGreaterThan(now.getTime());
  });

  it('imposes no expiry on no-expiry entries, merged or untouched', () => {
    const plan = planPantryTransfer(
      milkLine,
      [
        { ingredient: 'milk', quantity: '100', unit: 'ml' },
        { ingredient: 'rice', quantity: '1000', unit: 'g' },
      ],
      { dairy: 7 },
      now
    );
    // Milk line is not covered (100 < 500), so it transfers and merges.
    const milk = plan.pantry.find((p) => p.ingredient === 'milk');
    expect(milk?.quantity).toBe('600');
    expect(milk?.expiresAt).toBeUndefined();
    const rice = plan.pantry.find((p) => p.ingredient === 'rice');
    expect(rice?.expiresAt).toBeUndefined();
  });
});

describe('partial pantry quantities', () => {
  const line = (ingredient: string, quantity: number, unit?: string): IGroceryItem => ({
    ingredient,
    category: 'other',
    checked: false,
    quantity,
    unit,
    portions: 1,
    portionAmounts: [{ quantity, unit }],
  });

  it('reports required/pantry/remaining for a partly covered line', () => {
    const [chicken] = assessItemsPantry(
      [line('chicken', 500, 'g')],
      [{ ingredient: 'chicken', quantity: '0.2', unit: 'kg' }]
    );
    expect(chicken?.inPantry).toBe(false);
    expect(chicken?.pantryStatus).toBe('insufficient');
    expect(chicken?.pantryAmounts).toEqual([
      { required: 500, pantry: 200, remaining: 300, unit: 'g' },
    ]);
  });

  it('caps the pantry share at the requirement when fully covered', () => {
    const [rice] = assessItemsPantry(
      [line('rice', 500, 'g')],
      [{ ingredient: 'rice', quantity: '2', unit: 'kg' }]
    );
    expect(rice?.inPantry).toBe(true);
    expect(rice?.pantryAmounts).toEqual([
      { required: 500, pantry: 500, remaining: 0, unit: 'g' },
    ]);
  });

  it('allocates partial stock so a later line cannot reuse it', () => {
    const out = assessItemsPantry(
      [line('chicken', 150, 'g'), line('chicken', 80, 'g')],
      [{ ingredient: 'chicken', quantity: '100', unit: 'g' }]
    );
    expect(out.map((i) => i.inPantry)).toEqual([false, false]);
    expect(out[0]?.pantryAmounts).toEqual([
      { required: 150, pantry: 100, remaining: 50, unit: 'g' },
    ]);
    expect(out[1]?.pantryAmounts).toEqual([
      { required: 80, pantry: 0, remaining: 80, unit: 'g' },
    ]);
  });

  it('splits each compatible unit of a multi-unit line', () => {
    const garlic: IGroceryItem = {
      ingredient: 'garlic',
      category: 'produce',
      checked: false,
      quantity: 4,
      unit: 'cloves',
      portions: 1,
      portionAmounts: [
        { quantity: 4, unit: 'cloves' },
        { quantity: 5, unit: 'ml' },
      ],
    };
    const [out] = assessItemsPantry([garlic], [
      { ingredient: 'garlic', quantity: '2', unit: 'clove' },
      { ingredient: 'garlic', quantity: '1', unit: 'tsp' },
    ]);
    expect(out?.inPantry).toBe(false);
    expect(out?.pantryAmounts).toEqual([
      { required: 4, pantry: 2, remaining: 2, unit: 'cloves' },
      { required: 5, pantry: 5, remaining: 0, unit: 'ml' },
    ]);
  });

  it('gives no split for unknown, expired-only, or incomparable stock', () => {
    const unknown = assessItemsPantry([line('rice', 500, 'g')], [{ ingredient: 'rice' }]);
    expect(unknown[0]?.inPantry).toBe(true);
    expect(unknown[0]?.pantryAmounts).toBeUndefined();

    const expired = assessItemsPantry(
      [line('milk', 500, 'ml')],
      [
        {
          ingredient: 'milk',
          quantity: '1000',
          unit: 'ml',
          expiresAt: new Date(Date.now() - 1000),
        },
      ]
    );
    expect(expired[0]?.inPantry).toBe(false);
    expect(expired[0]?.pantryStatus).toBe('expired');
    expect(expired[0]?.pantryAmounts).toBeUndefined();

    const incomparable = assessItemsPantry(
      [line('chicken', 500, 'g')],
      [{ ingredient: 'chicken', quantity: '2', unit: 'pcs' }]
    );
    expect(incomparable[0]?.inPantry).toBe(true);
    expect(incomparable[0]?.pantryAmounts).toBeUndefined();
  });

  it('aggregate attaches the split to generated lines', () => {
    const out = aggregateGroceryItems(
      [{ title: 'A', ingredients: [{ name: 'Chicken', quantity: 500, unit: 'g' }] }],
      { pantry: [{ ingredient: 'chicken', quantity: '200', unit: 'g' }] }
    ) as Array<IGroceryItem & { pantryAmounts?: unknown }>;
    expect(out[0]?.inPantry).toBe(false);
    expect(out[0]?.pantryAmounts).toEqual([
      { required: 500, pantry: 200, remaining: 300, unit: 'g' },
    ]);
  });
});

describe('grocery water and chili polish', () => {
  it('excludes plain water, keeps coconut water, names chilies chili', () => {
    const out = aggregateGroceryItems([{
      title: 'Curry',
      ingredients: [
        { name: 'Water', quantity: 1, unit: 'l' },
        { name: 'hot water', quantity: 200, unit: 'ml' },
        { name: 'Coconut water', quantity: 200, unit: 'ml' },
        { name: 'red chillies', quantity: 3, unit: 'pcs' },
      ],
    }]);
    const names = out.map((i) => i.ingredient);
    expect(names).not.toContain('water');
    expect(names).not.toContain('hot water');
    expect(names).toContain('coconut water');
    expect(names).toContain('red chili');
  });
});
