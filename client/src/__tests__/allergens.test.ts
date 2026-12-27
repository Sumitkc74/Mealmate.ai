import { describe, it, expect } from 'vitest';
import {
  allergyConflictMessage,
  expandAllergies,
  findAllergyConflict,
  ingredientMatchesTerm,
} from '@/lib/allergens';
import { ALLERGEN_PRESETS } from '@/components/pantry/allergenPresets';

describe('expandAllergies', () => {
  it('expands a group allergy to its members', () => {
    const expanded = expandAllergies(['dairy']);
    expect(expanded.has('milk')).toBe(true);
    expect(expanded.has('butter')).toBe(true);
    expect(expanded.has('cheese')).toBe(true);
    expect(expanded.has('yogurt')).toBe(true);
    // The original term is kept too.
    expect(expanded.has('dairy')).toBe(true);
  });

  it('keeps a non-group term as itself only', () => {
    expect(expandAllergies(['mustard'])).toEqual(new Set(['mustard']));
  });

  it('expands sesame to tahini and catches the added members', () => {
    expect(expandAllergies(['sesame']).has('tahini')).toBe(true);
    expect(findAllergyConflict(['tahini'], ['sesame'])?.allergy).toBe('sesame');
    expect(findAllergyConflict(['squid'], ['shellfish'])?.allergy).toBe('shellfish');
    expect(findAllergyConflict(['yoghurt'], ['dairy'])?.allergy).toBe('dairy');
    expect(findAllergyConflict(['paneer'], ['dairy'])?.allergy).toBe('dairy');
    expect(findAllergyConflict(['mayo'], ['eggs'])?.allergy).toBe('eggs');
  });

  it('returns an empty set for no allergies', () => {
    expect(expandAllergies([]).size).toBe(0);
  });
});

describe('findAllergyConflict', () => {
  it('reports the ingredient and the saved group allergy for a member ingredient', () => {
    const conflict = findAllergyConflict(
      ['flour', 'milk', 'egg', 'butter', 'sugar'],
      ['dairy']
    );
    expect(conflict).not.toBeNull();
    expect(conflict?.ingredient).toBe('milk');
    expect(conflict?.allergy).toBe('dairy');
  });

  it('catches a saved member allergy directly', () => {
    expect(
      findAllergyConflict(['flour', 'milk'], ['milk'])
    ).toEqual({ ingredient: 'milk', allergy: 'milk' });
  });

  it('returns null when nothing conflicts', () => {
    expect(findAllergyConflict(['rice', 'tomato', 'garlic'], ['dairy'])).toBeNull();
    expect(findAllergyConflict(['flour', 'milk'], [])).toBeNull();
    expect(findAllergyConflict([], ['dairy'])).toBeNull();
  });

  it('does not falsely match eggplant for an eggs allergy (whole-word matching)', () => {
    expect(findAllergyConflict(['eggplant', 'rice'], ['eggs'])).toBeNull();
    expect(findAllergyConflict(['egg'], ['eggs'])).not.toBeNull();
  });

  it('matches multi-word terms (heavy cream) and plurals (eggs)', () => {
    expect(findAllergyConflict(['heavy cream', 'sugar'], ['dairy'])).toEqual({
      ingredient: 'heavy cream',
      allergy: 'dairy',
    });
    expect(findAllergyConflict(['eggs', 'flour'], ['egg'])).toEqual({
      ingredient: 'eggs',
      allergy: 'egg',
    });
  });

  it('does not block a plant milk for a dairy allergy', () => {
    // Thai Green Curry's only "milk" is coconut milk: not dairy.
    expect(
      findAllergyConflict(
        ['chicken breast', 'green curry paste', 'coconut milk', 'rice'],
        ['dairy']
      )
    ).toBeNull();
    expect(findAllergyConflict(['coconut milk', 'rice'], ['milk'])).toBeNull();
    expect(findAllergyConflict(['oat milk', 'banana'], ['dairy'])).toBeNull();
    expect(findAllergyConflict(['almond milk', 'banana'], ['dairy'])).toBeNull();
  });

  it('still blocks a recipe with plant milk AND real milk for a dairy allergy', () => {
    expect(
      findAllergyConflict(['coconut milk', 'milk', 'rice'], ['dairy'])
    ).toEqual({ ingredient: 'milk', allergy: 'dairy' });
  });

  it('still blocks soy milk for a soy allergy, but not for a dairy allergy', () => {
    expect(findAllergyConflict(['soy milk', 'sugar'], ['soy'])).toEqual({
      ingredient: 'soy milk',
      allergy: 'soy',
    });
    expect(findAllergyConflict(['soy milk', 'sugar'], ['dairy'])).toBeNull();
  });
});

describe('built-in allergen presets', () => {
  // Representative ingredient per preset id, from the review spec.
  // Preset ids come from ALLERGEN_PRESETS itself so this test stays in
  // sync if a preset is added later.
  const REPRESENTATIVE: Record<string, string> = {
    peanuts: 'peanut butter',
    'tree-nuts': 'almonds',
    dairy: 'milk',
    eggs: 'egg',
    shellfish: 'shrimp',
    fish: 'salmon',
    wheat: 'barley',
    soy: 'tofu',
    sesame: 'sesame seeds',
    alliums: 'garlic',
    mustard: 'mustard',
    celery: 'celery',
    sulfites: 'sodium sulfite',
  };

  it('has a representative ingredient for every built-in preset', () => {
    expect(ALLERGEN_PRESETS.length).toBe(13);
    for (const preset of ALLERGEN_PRESETS) {
      expect(REPRESENTATIVE[preset.id]).toBeDefined();
    }
  });

  for (const [presetId, ingredient] of Object.entries(REPRESENTATIVE)) {
    it(`preset ${presetId} blocks its representative ingredient ${ingredient}`, () => {
      expect(ALLERGEN_PRESETS.some((p) => p.id === presetId)).toBe(true);
      const conflict = findAllergyConflict([ingredient, 'rice'], [presetId]);
      expect(conflict).not.toBeNull();
      expect(conflict?.ingredient).toBe(ingredient);
      expect(conflict?.allergy).toBe(presetId);
      expect(findAllergyConflict(['rice', 'tomato'], [presetId])).toBeNull();
    });
  }
});

describe('allergy warning wording', () => {
  it('catches calamari under shellfish, like the server and AI lists', () => {
    expect(findAllergyConflict(['calamari'], ['shellfish'])?.allergy).toBe('shellfish');
  });

  it('warns plainly without claiming a recipe is free of an allergen', () => {
    const message = allergyConflictMessage({ ingredient: 'peanut butter', allergy: 'peanuts' });
    expect(message).toContain('peanut butter');
    expect(message).toContain('peanuts');
    expect(message).not.toMatch(/safe|guarantee/i);
  });
});

describe('false ingredient matches (whole-word allergens)', () => {
  it('does not match eggplant/peanut/licorice substrings', () => {
    expect(findAllergyConflict(['eggplant'], ['eggs'])).toBeNull();
    expect(findAllergyConflict(['peanut'], ['pea'])).toBeNull();
    expect(findAllergyConflict(['licorice'], ['rice'])).toBeNull();
  });

  it('peanut butter is not dairy butter; almond flour is not gluten flour', () => {
    expect(findAllergyConflict(['peanut butter'], ['dairy'])).toBeNull();
    expect(findAllergyConflict(['almond flour'], ['gluten'])).toBeNull();
  });

  it('real compounds still match: buttermilk is dairy, egg white is egg', () => {
    expect(findAllergyConflict(['buttermilk'], ['dairy'])).not.toBeNull();
    expect(findAllergyConflict(['egg white'], ['eggs'])).not.toBeNull();
    expect(findAllergyConflict(['peanut butter'], ['peanuts'])).not.toBeNull();
  });
});

describe('derivative and alternative names (server/ai-service sync)', () => {
  it('catches derivatives whose name hides the allergen', () => {
    // ghee/whey/lactose/casein are milk; albumin/meringue are egg;
    // seitan/semolina are gluten; tahini is sesame.
    expect(ingredientMatchesTerm('ghee', 'milk')).toBe(true);
    expect(ingredientMatchesTerm('whey protein', 'dairy')).toBe(true);
    expect(ingredientMatchesTerm('lactose', 'milk')).toBe(true);
    expect(ingredientMatchesTerm('sodium caseinate', 'casein')).toBe(true);
    expect(ingredientMatchesTerm('albumin', 'egg')).toBe(true);
    expect(ingredientMatchesTerm('meringue', 'egg')).toBe(true);
    expect(ingredientMatchesTerm('seitan', 'gluten')).toBe(true);
    expect(ingredientMatchesTerm('semolina', 'wheat')).toBe(true);
    expect(ingredientMatchesTerm('tahini', 'sesame')).toBe(true);
    expect(findAllergyConflict(['ghee'], ['dairy'])?.allergy).toBe('dairy');
    expect(findAllergyConflict(['seitan'], ['gluten'])?.allergy).toBe('gluten');
  });

  it('catches alternative names: groundnut, prawn, shoyu', () => {
    expect(ingredientMatchesTerm('groundnut oil', 'peanut')).toBe(true);
    expect(ingredientMatchesTerm('prawns', 'shrimp')).toBe(true);
    expect(ingredientMatchesTerm('shoyu', 'soy')).toBe(true);
    expect(findAllergyConflict(['prawn'], ['shellfish'])?.allergy).toBe('shellfish');
  });

  it('safe compounds are not the allergen food', () => {
    expect(ingredientMatchesTerm('sunflower seed butter', 'butter')).toBe(false);
    expect(ingredientMatchesTerm('butter beans', 'butter')).toBe(false);
    expect(ingredientMatchesTerm('cream of tartar', 'cream')).toBe(false);
    expect(ingredientMatchesTerm('coconut yogurt', 'yogurt')).toBe(false);
    expect(ingredientMatchesTerm('vegan cheese', 'cheese')).toBe(false);
    expect(ingredientMatchesTerm('plant based cheese', 'cheese')).toBe(false);
    expect(findAllergyConflict(['sunflower seed butter'], ['dairy'])).toBeNull();
    expect(findAllergyConflict(['butter beans'], ['dairy'])).toBeNull();
    expect(findAllergyConflict(['coconut yogurt'], ['dairy'])).toBeNull();
    expect(findAllergyConflict(['vegan cheese'], ['dairy'])).toBeNull();
    // Real foods beside a safe compound still match.
    expect(ingredientMatchesTerm('butter beans and butter', 'butter')).toBe(true);
    expect(ingredientMatchesTerm('coconut yogurt and yogurt', 'yogurt')).toBe(true);
  });
});
