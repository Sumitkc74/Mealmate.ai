import { describe, it, expect } from 'vitest';
import {
  isSubstitutionSafe,
  substitutionAllergenWarnings,
} from '@/lib/substitutions';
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

describe('substitutionAllergenWarnings', () => {
  const allergensOf = (substitute: string, context = 'general', notes = '', saved: string[] = []) =>
    substitutionAllergenWarnings({ substitute, context, notes }, saved);

  it('names the allergen a swap introduces, even when not saved', () => {
    expect(allergensOf('almond flour', 'low-carb').map((w) => w.allergen)).toEqual([
      'tree nuts',
    ]);
    expect(allergensOf('cashew cream + lemon juice', 'vegan')[0]!.message).toContain(
      'Contains tree nuts'
    );
    expect(allergensOf('tamari', 'gluten-free').map((w) => w.allergen)).toEqual(['soy']);
    expect(allergensOf('peanut butter').map((w) => w.allergen)).toEqual(['peanuts']);
    expect(allergensOf('tahini').map((w) => w.allergen)).toEqual(['sesame']);
  });

  it('warns on implied allergens whose name never says so', () => {
    expect(allergensOf('pecorino romano', 'sheep-dairy', "Made from sheep's milk.").map((w) => w.allergen)).toEqual(['dairy (milk)']);
    // Ghee is dairy even when sold as lactose-free.
    expect(allergensOf('ghee', 'lactose-free').map((w) => w.allergen)).toEqual(['dairy (milk)']);
    expect(allergensOf('hummus').map((w) => w.allergen)).toEqual(['sesame']);
    expect(allergensOf('worcestershire sauce + splash water').map((w) => w.allergen)).toContain('fish');
  });

  it('does not false-warn plant milks, qualified flours or certified gluten-free oats', () => {
    expect(allergensOf('canned full-fat coconut milk', 'vegan')).toEqual([]);
    expect(allergensOf('soy milk + 1 tbsp apple cider vinegar', 'vegan').map((w) => w.allergen)).toEqual(['soy']);
    expect(allergensOf('oat flour (certified gluten-free)', 'gluten-free')).toEqual([]);
    expect(allergensOf('1:1 gluten-free baking blend (with xanthan gum)', 'gluten-free')).toEqual([]);
    expect(allergensOf('nutritional yeast', 'vegan')).toEqual([]);
    expect(allergensOf('olive oil', 'savoury')).toEqual([]);
  });

  it('warns ordinary oats about wheat cross-contact', () => {
    const warnings = allergensOf('oat flour');
    expect(warnings.map((w) => w.allergen)).toEqual(['wheat/gluten']);
    expect(warnings[0]!.message).toContain('cross-contaminated');
  });

  it('marks warnings matching a saved allergy more strongly', () => {
    const [warning] = allergensOf('almond milk', 'baking', '', ['tree-nuts']);
    expect(warning!.saved).toBe(true);
    expect(warning!.message).toContain('matches your saved allergy');
    const [unsaved] = allergensOf('almond milk', 'baking', '', ['dairy']);
    expect(unsaved!.saved).toBe(false);
  });

  it('warns on allergens an instruction in the notes tells you to add', () => {
    const warnings = allergensOf(
      'almond flour',
      'low-carb',
      'Moister, requires extra egg or binder.'
    );
    expect(warnings.map((w) => w.allergen)).toEqual(
      expect.arrayContaining(['tree nuts', 'egg'])
    );
    // A comparison is not an instruction: aquafaba must not warn egg.
    expect(
      allergensOf('1/4 cup aquafaba (chickpea liquid)', 'vegan', 'Whips like egg whites.')
    ).toEqual([]);
  });
});
