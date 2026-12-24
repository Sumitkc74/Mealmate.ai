import { pantryMatchFor, createPantryMatchAssessor } from '../utils/pantryMatch';
import { assessItemsPantry } from '../utils/groceryAggregator';

describe('shared pantry percent (server mirror of client formula)', () => {
  const ingredients = [
    { name: 'rice', quantity: 500, unit: 'g' },
    { name: 'salt', quantity: 1, unit: 'tsp' },
    { name: 'egg', quantity: 2, unit: 'pcs' },
  ];
  const pantry = [
    { ingredient: 'rice', quantity: '200', unit: 'g' },
    { ingredient: 'salt', quantity: '2', unit: 'tsp' },
  ];

  it('matches the client card/detail percent for the same inputs', () => {
    const match = pantryMatchFor({ ingredients }, pantry);
    expect(match?.percent).toBe(47); // (0.4 + 1 + 0) / 3, as client
    expect(match?.cookable).toBe(false);
    expect(match?.details.map((d) => d.credit)).toEqual([0.4, 1, 0]);
  });

  it('grocery lines carry the same per-line percent and partial credit', () => {
    const lines = assessItemsPantry(
      ingredients.map((i) => ({
        ingredient: i.name,
        category: 'other' as const,
        checked: false,
        inPantry: false,
        quantity: i.quantity,
        unit: i.unit,
        portions: 1,
        portionAmounts: [{ quantity: i.quantity, unit: i.unit }],
      })),
      pantry
    );
    expect(lines.map((l) => l.pantryPercent)).toEqual([40, 100, 0]);
    expect(lines.map((l) => l.inPantry)).toEqual([false, true, false]);
  });

  it('partial + incomparable does not inflate to 100%; allocation is shared', () => {
    const match = pantryMatchFor(
      {
        ingredients: [
          { name: 'garlic', quantity: 100, unit: 'g' },
          { name: 'garlic', quantity: 4, unit: 'cloves' },
        ],
      },
      [{ ingredient: 'garlic', quantity: '40', unit: 'g' }]
    );
    expect(match?.percent).toBe(70);
    expect(match?.cookable).toBe(false);

    const assess = createPantryMatchAssessor([
      { ingredient: 'rice', quantity: '500', unit: 'g' },
    ]);
    const recipe = [{ name: 'rice', quantity: 500, unit: 'g' }];
    expect(assess(recipe)?.percent).toBe(100);
    expect(assess(recipe)?.percent).toBe(0);
  });
});
