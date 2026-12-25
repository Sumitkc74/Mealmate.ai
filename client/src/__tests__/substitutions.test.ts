import { describe, it, expect } from 'vitest';
import { isSubstitutionSafe } from '@/lib/substitutions';
import { findAllergyConflict } from '@/lib/allergens';

describe('isSubstitutionSafe', () => {
  it('blocks substitutes conflicting with allergies or hard diets', () => {
    expect(
      isSubstitutionSafe(
        { substitute: 'almond milk', context: 'baking', notes: '' },
        ['tree-nuts'],
        []
      )
    ).toBe(false);
    expect(
      isSubstitutionSafe(
        { substitute: 'plain Greek yogurt', context: 'general', notes: '' },
        [],
        ['vegan']
      )
    ).toBe(false);
    expect(
      isSubstitutionSafe(
        { substitute: 'cashew cream + lemon juice', context: 'vegan', notes: '' },
        [],
        ['vegan']
      )
    ).toBe(true);
  });

  it('blocks implied allergens whose name never says so', () => {
    // Client mirror of the server/ai-service compound-food rules.
    expect(findAllergyConflict(['pecorino romano'], ['dairy'])).not.toBeNull();
    expect(findAllergyConflict(['worcestershire sauce'], ['fish'])).not.toBeNull();
    expect(findAllergyConflict(['hummus'], ['sesame'])).not.toBeNull();
    expect(
      isSubstitutionSafe(
        { substitute: 'pecorino romano', context: 'sheep-dairy', notes: "Made from sheep's milk." },
        ['dairy'],
        []
      )
    ).toBe(false);
  });

  it('blocks instructions in the notes that add a conflicting ingredient', () => {
    const almondFlour = {
      substitute: 'almond flour',
      context: 'low-carb',
      notes: 'Moister, requires extra egg or binder.',
    };
    expect(isSubstitutionSafe(almondFlour, ['eggs'], [])).toBe(false);
    expect(isSubstitutionSafe(almondFlour, [], ['vegan'])).toBe(false);
    // No egg/vegan constraint: the swap itself is fine.
    expect(isSubstitutionSafe(almondFlour, [], [])).toBe(true);
  });

  it('keeps comparisons in the notes that are not instructions', () => {
    expect(
      isSubstitutionSafe(
        {
          substitute: '1/4 cup aquafaba (chickpea liquid)',
          context: 'vegan',
          notes: 'Whips like egg whites for meringues and batters.',
        },
        ['eggs'],
        ['vegan']
      )
    ).toBe(true);
  });

  it('keeps explicitly safe labels and soft preferences unfiltered', () => {
    expect(
      isSubstitutionSafe(
        { substitute: '1:1 gluten-free baking blend (with xanthan gum)', context: 'gluten-free', notes: '' },
        ['gluten'],
        ['gluten-free']
      )
    ).toBe(true);
    expect(
      isSubstitutionSafe(
        { substitute: 'plain Greek yogurt', context: 'general', notes: '' },
        [],
        ['keto']
      )
    ).toBe(true);
  });
});
