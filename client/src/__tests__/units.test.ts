import { describe, it, expect } from 'vitest';
import {
  EXACT_UNITS,
  KITCHEN_UNIT_TO_BASE,
  KITCHEN_VOLUME_TO_ML,
  WEIGHT_TO_G,
} from '@/lib/units';
import { convertQuantity } from '@/lib/unitConversion';

describe('central unit tables (lib/units)', () => {
  it('kitchen measures are internally consistent', () => {
    expect(KITCHEN_VOLUME_TO_ML.tbsp).toBe(3 * KITCHEN_VOLUME_TO_ML.tsp!);
    expect(KITCHEN_VOLUME_TO_ML.cup).toBe(16 * KITCHEN_VOLUME_TO_ML.tbsp!);
    expect(KITCHEN_UNIT_TO_BASE.tbsp).toEqual({ base: 'ml', mul: 15 });
    expect(KITCHEN_UNIT_TO_BASE.lb).toEqual({ base: 'g', mul: 453.592 });
  });

  it('exact display measures differ from kitchen only for spoon/cup', () => {
    expect(EXACT_UNITS.tbsp).toEqual(['volume', 14.787]);
    expect(EXACT_UNITS.cup).toEqual(['volume', 236.588]);
    expect(EXACT_UNITS.oz).toEqual(['weight', WEIGHT_TO_G.oz]);
    expect(EXACT_UNITS.kg).toEqual(['weight', 1000]);
  });

  it('convertQuantity still uses the exact table', () => {
    expect(convertQuantity(1, 'cup', 'metric')).toEqual({
      quantity: 235,
      unit: 'ml',
    });
    expect(convertQuantity(1000, 'g', 'metric')).toEqual({
      quantity: 1,
      unit: 'kg',
    });
  });
});
