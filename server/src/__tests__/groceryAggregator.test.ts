import { aggregateGroceryItems, categorize } from '../utils/groceryAggregator';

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
    // Primary = largest per-unit total (1 tsp = 5 ml > 4 cloves).
    expect(garlic[0]?.quantity).toBe(5);
    expect(garlic[0]?.unit).toBe('ml');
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
});
