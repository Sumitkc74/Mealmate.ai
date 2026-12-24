import { describe, it, expect } from 'vitest';
import {
  expiryStatus,
  findPantryDuplicate,
  knownIngredientNames,
  mergePantryItem,
} from '@/lib/pantryItems';
import { copyDayIntoDays, excludeMealsFromDay, lockKey, toggleLock } from '@/lib/plannerCopyLock';
import type { MealPlanDay } from '@/types';

const day = (over: Partial<MealPlanDay>): MealPlanDay => ({
  day: 'Monday',
  breakfast: [],
  lunch: [],
  dinner: [],
  drinks: [],
  snacks: [],
  ...over,
});

describe('pantryItems', () => {
  it('merges same name+unit numeric quantities, keeping later expiry', () => {
    const items = [
      { ingredient: 'Rice', quantity: '1.5', unit: 'kg', expiresAt: '2027-01-01T00:00:00Z' },
    ];
    const result = mergePantryItem(items, {
      ingredient: 'rice',
      quantity: '2',
      unit: 'KG',
      expiresAt: '2027-02-01T00:00:00Z',
    });
    expect(result.merged).toBe(true);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      quantity: '3.5',
      expiresAt: '2027-02-01T00:00:00Z',
    });
  });

  it('appends when unit differs or quantity is not numeric', () => {
    const items = [{ ingredient: 'rice', quantity: '1', unit: 'kg' }];
    expect(mergePantryItem(items, { ingredient: 'rice', quantity: '2', unit: 'bag' }).items).toHaveLength(2);
    expect(mergePantryItem(items, { ingredient: 'rice', quantity: 'some', unit: 'kg' }).merged).toBe(false);
    expect(findPantryDuplicate(items, { ingredient: 'RICE', unit: 'kg' })).toBe(items[0]);
    expect(findPantryDuplicate(items, { ingredient: 'rice', unit: 'g' })).toBeUndefined();
  });

  it('flags expired and within-7-days, not 8 days', () => {
    const now = Date.parse('2026-12-22T12:00:00Z');
    expect(expiryStatus('2026-12-21T12:00:00Z', now).status).toBe('expired');
    expect(expiryStatus('2026-12-29T12:00:00Z', now)).toMatchObject({ status: 'expiring', daysLeft: 7 });
    expect(expiryStatus('2026-12-30T12:00:00Z', now).status).toBe('fresh');
    expect(expiryStatus(undefined, now).status).toBe('stable');
  });

  it('dedupes known names from pantry, recipes, and the common list', () => {
    const names = knownIngredientNames([{ ingredient: 'Quinoa' }], ['quinoa', 'Miso Paste']);
    expect(names.filter((n) => n === 'quinoa')).toHaveLength(1);
    expect(names).toContain('miso paste');
    expect(names).toContain('olive oil');
  });
});

describe('plannerCopyLock', () => {
  it('toggles date+slot locks', () => {
    const locked = toggleLock(new Set(), '2026-12-23', 'dinner');
    expect(locked.has(lockKey('2026-12-23', 'dinner'))).toBe(true);
    expect(toggleLock(locked, '2026-12-23', 'dinner').size).toBe(0);
  });

  it('copies missing meals only, keeping target meals', () => {
    const source = day({ breakfast: ['r1'], dinner: ['r2', 'r3'] });
    const target = [day({ day: 'Tuesday', dinner: ['r2'] })];
    const result = copyDayIntoDays(source, target, 'Tuesday');
    expect(result.copied).toBe(2);
    expect(result.skipped).toBe(1);
    const tuesday = result.days.find((d) => d.day === 'Tuesday')!;
    expect(tuesday.breakfast).toEqual(['r1']);
    expect(tuesday.dinner).toEqual(['r2', 'r3']);
  });

  it('bulk copy source hard-excludes allergy-conflicting meals', () => {
    const source = day({ breakfast: ['safe'], dinner: ['peanut-recipe', 'safe-2'] });
    const screened = excludeMealsFromDay(source, new Set(['peanut-recipe']));
    expect(screened.excluded).toBe(1);
    const result = copyDayIntoDays(screened.day, [day({ day: 'Tuesday' })], 'Tuesday');
    const tuesday = result.days.find((d) => d.day === 'Tuesday')!;
    expect(tuesday.dinner).toEqual(['safe-2']);
    expect(result.copied).toBe(2);
  });
});
