import { describe, it, expect } from 'vitest';
import {
  MAX_ITEMS_PER_SLOT,
  addItemToDays,
  normalizeMealPlan,
  planDaysPayload,
  removeItemFromDays,
  slotItems,
} from '@/lib/mealPlanSlots';
import type { MealPlan, Recipe } from '@/types';

function recipe(id: string): Recipe {
  return {
    id,
    slug: id,
    title: `Recipe ${id}`,
    ingredients: [],
    instructions: [],
    prepTime: 1,
    cookTime: 1,
    servings: 1,
    tags: [],
    difficulty: 'easy',
  };
}

describe('mealPlanSlots', () => {
  it('normalizes legacy single/null slot values to arrays', () => {
    expect(slotItems(null)).toEqual([]);
    expect(slotItems(undefined)).toEqual([]);
    expect(slotItems('r1')).toEqual(['r1']);
    expect(slotItems(recipe('r1'))).toHaveLength(1);
    expect(slotItems([recipe('r1'), null, 'r2'])).toHaveLength(2);
  });

  it('normalizes a legacy plan: every box becomes an array, drinks merged', () => {
    const legacy = {
      id: 'p1',
      user: 'u1',
      weekStartDate: '2026-11-23',
      days: [
        { day: 'Monday', breakfast: recipe('r1'), lunch: null, dinner: 'r2' },
        { day: 'Tuesday' },
      ],
    } as unknown as MealPlan;
    const plan = normalizeMealPlan(legacy);
    expect(plan.days).toHaveLength(7);
    const monday = plan.days[0]!;
    expect(monday.breakfast.map((i) => (typeof i === 'string' ? i : i.id))).toEqual(['r1']);
    expect(monday.lunch).toEqual([]);
    expect(monday.dinner).toEqual(['r2']);
    expect(monday.drinks).toEqual([]);
    expect(monday.snacks).toEqual([]);
  });

  it('caps a box at 6 items when normalizing', () => {
    const many = Array.from({ length: 9 }, (_, i) => `r${i}`);
    expect(slotItems(many)).toHaveLength(MAX_ITEMS_PER_SLOT);
  });

  it('adding a second recipe keeps the first; duplicates and full boxes are refused', () => {
    const days = normalizeMealPlan({
      days: [{ day: 'Monday', dinner: [recipe('r1')] }],
    } as unknown as MealPlan).days;
    const withSecond = addItemToDays(days, 'Monday', 'dinner', recipe('r2'));
    expect(withSecond?.[0]?.dinner).toHaveLength(2);
    // Exact duplicate in the same box: refused.
    expect(addItemToDays(withSecond!, 'Monday', 'dinner', recipe('r1'))).toBeNull();
    // Same recipe in a different box is fine; legacy 'drinks' adds to dinner.
    expect(addItemToDays(withSecond!, 'Monday', 'snacks', recipe('r1'))?.[0]?.snacks).toHaveLength(1);
    expect(addItemToDays(withSecond!, 'Monday', 'drinks', recipe('r9'))?.[0]?.dinner).toHaveLength(3);
    // Full box: refused.
    let full = withSecond!;
    for (const id of ['r3', 'r4', 'r5', 'r6']) {
      full = addItemToDays(full, 'Monday', 'dinner', recipe(id))!;
    }
    expect(full[0]?.dinner).toHaveLength(MAX_ITEMS_PER_SLOT);
    expect(addItemToDays(full, 'Monday', 'dinner', recipe('r7'))).toBeNull();
  });

  it('removing one recipe keeps the rest of the box', () => {
    const days = normalizeMealPlan({
      days: [{ day: 'Monday', drinks: [recipe('r1'), recipe('r2')] }],
    } as unknown as MealPlan).days;
    // Legacy drinks merged into dinner; removing via 'drinks' hits dinner.
    const next = removeItemFromDays(days, 'Monday', 'drinks', 'r1');
    expect(next[0]?.dinner.map((i) => (typeof i === 'string' ? i : i.id))).toEqual(['r2']);
    expect(next[0]?.drinks).toEqual([]);
  });

  it('builds a full-week payload of id arrays for every box', () => {
    const days = normalizeMealPlan({
      days: [{ day: 'Monday', dinner: [recipe('r1'), 'r2'], drinks: [recipe('r3')] }],
    } as unknown as MealPlan).days;
    const payload = planDaysPayload(days);
    expect(payload).toHaveLength(7);
    expect(payload[0]).toEqual({
      day: 'Monday',
      breakfast: [],
      lunch: [],
      dinner: ['r1', 'r2', 'r3'],
      drinks: [],
      snacks: [],
    });
  });
});
