import { expandAllergies, findAllergyConflict } from '../utils/allergens';
import { findDietaryConflict } from '../utils/dietary';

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

  it('expands sesame to tahini and new dairy/egg/shellfish members', () => {
    expect(expandAllergies(['sesame']).has('tahini')).toBe(true);
    expect(expandAllergies(['dairy']).has('paneer')).toBe(true);
    expect(expandAllergies(['dairy']).has('yoghurt')).toBe(true);
    expect(expandAllergies(['eggs']).has('mayo')).toBe(true);
    expect(expandAllergies(['shellfish']).has('squid')).toBe(true);
  });

  it('returns an empty set for no allergies', () => {
    expect(expandAllergies([]).size).toBe(0);
  });
});

describe('findAllergyConflict', () => {
  it('reports the ingredient and the saved group allergy for a member ingredient', () => {
    const conflict = findAllergyConflict(['flour', 'milk', 'egg', 'butter', 'sugar'], ['dairy']);
    expect(conflict).not.toBeNull();
    expect(conflict?.ingredient).toBe('milk');
    expect(conflict?.allergy).toBe('dairy');
  });

  it('catches a saved member allergy directly', () => {
    expect(findAllergyConflict(['flour', 'milk'], ['milk'])).toEqual({
      ingredient: 'milk',
      allergy: 'milk',
    });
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
    expect(findAllergyConflict(['coconut milk', 'milk', 'rice'], ['dairy'])).toEqual({
      ingredient: 'milk',
      allergy: 'dairy',
    });
  });

  it('still blocks soy milk for a soy allergy, but not for a dairy allergy', () => {
    expect(findAllergyConflict(['soy milk', 'sugar'], ['soy'])).toEqual({
      ingredient: 'soy milk',
      allergy: 'soy',
    });
    expect(findAllergyConflict(['soy milk', 'sugar'], ['dairy'])).toBeNull();
  });
});

describe('new allergen member mappings', () => {
  it.each([
    ['sesame', 'tahini'],
    ['dairy', 'paneer'],
    ['dairy', 'yoghurt'],
    ['eggs', 'mayo'],
    ['shellfish', 'squid'],
  ])('%s allergy blocks %s', (preset, ingredient) => {
    expect(findAllergyConflict([ingredient, 'rice'], [preset])).not.toBeNull();
  });
});

describe('built-in allergen presets', () => {
  // Preset ids from client/src/components/pantry/allergenPresets.ts —
  // hardcoded here (with this pointer) because the server cannot import
  // the client module; keep in sync if a preset is added. The
  // representative ingredients are the ones from the review spec.
  const PRESET_CASES: Array<[string, string]> = [
    ['peanuts', 'peanut butter'],
    ['tree-nuts', 'almonds'],
    ['dairy', 'milk'],
    ['eggs', 'egg'],
    ['shellfish', 'shrimp'],
    ['fish', 'salmon'],
    ['wheat', 'barley'],
    ['soy', 'tofu'],
    ['sesame', 'sesame seeds'],
    ['alliums', 'garlic'],
    ['mustard', 'mustard'],
    ['celery', 'celery'],
    ['sulfites', 'sodium sulfite'],
  ];

  for (const [preset, ingredient] of PRESET_CASES) {
    it(`preset ${preset} blocks its representative ingredient ${ingredient}`, () => {
      const conflict = findAllergyConflict([ingredient, 'rice'], [preset]);
      expect(conflict).not.toBeNull();
      expect(conflict?.ingredient).toBe(ingredient);
      expect(conflict?.allergy).toBe(preset);
      expect(findAllergyConflict(['rice', 'tomato'], [preset])).toBeNull();
    });
  }
});

describe('ai-service _text.py mirror: derivatives and alternative names', () => {
  // Synced Dec 27, 2026 with _COMPOUND_ALLERGEN_WORDS in
  // ai-service/app/_text.py. The client mirror
  // (client/src/lib/allergens.ts) needs the same sync.
  it.each([
    ['milk', 'ghee'],
    ['milk', 'whey protein'],
    ['dairy', 'ghee'],
    ['dairy', 'whey'],
    ['dairy', 'caseinate'],
    ['butter', 'ghee'],
    ['eggs', 'albumin'],
    ['egg', 'ovalbumin'],
    ['eggs', 'mayonnaise'],
    ['gluten', 'seitan'],
    ['wheat', 'seitan'],
    ['sesame', 'tahini'],
    ['peanuts', 'groundnut oil'],
    ['peanut', 'groundnut'],
    ['shrimp', 'prawns'],
    ['shellfish', 'prawn'],
    ['soy', 'shoyu'],
  ])('%s allergy blocks %s', (allergy, ingredient) => {
    expect(findAllergyConflict([ingredient, 'rice'], [allergy])).not.toBeNull();
  });
});

describe('ai-service _text.py mirror: safe compounds are not dairy', () => {
  it.each([
    'sunflower seed butter',
    'butter beans',
    'cream of tartar',
    'coconut yogurt',
    'soy yogurt',
    'vegan cheese',
    'plant based cheese',
    'plant-based cheese',
  ])('dairy allergy allows %s', (ingredient) => {
    expect(findAllergyConflict([ingredient, 'rice'], ['dairy'])).toBeNull();
  });

  it('safe compound plus the real allergen still blocks', () => {
    expect(findAllergyConflict(['butter beans', 'butter'], ['dairy'])).not.toBeNull();
    expect(findAllergyConflict(['coconut yogurt', 'yogurt'], ['dairy'])).not.toBeNull();
    expect(findAllergyConflict(['vegan cheese', 'cheese'], ['dairy'])).not.toBeNull();
    expect(findAllergyConflict(['cream of tartar', 'cream'], ['dairy'])).not.toBeNull();
    expect(findAllergyConflict(['sunflower seed butter', 'butter'], ['dairy'])).not.toBeNull();
  });

  it('soy yogurt still blocks a soy allergy', () => {
    expect(findAllergyConflict(['soy yogurt'], ['soy'])).not.toBeNull();
  });
});

describe('conflicting constraints: allergy and diet both enforced', () => {
  it('vegan + peanut allergy blocks peanut butter and chicken', () => {
    expect(findAllergyConflict(['peanut butter', 'rice'], ['peanut'])).not.toBeNull();
    expect(findDietaryConflict(['chicken', 'rice'], ['vegan'])).not.toBeNull();
    expect(findAllergyConflict(['tofu', 'rice'], ['peanut'])).toBeNull();
    expect(findDietaryConflict(['tofu', 'rice'], ['vegan'])).toBeNull();
  });
});
