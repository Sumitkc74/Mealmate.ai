import { describe, expect, it } from 'vitest';
import { looksLikeFullMeal } from '@/lib/snackWarning';
import { normalizeMealPlanDay } from '@/lib/mealPlanSlots';

describe('looksLikeFullMeal', () => {
  it('warns over 500 kcal, even when tagged snack', () => {
    expect(looksLikeFullMeal({ tags: ['snack'], nutrition: { calories: 650 } })).toBe(true);
  });
  it('warns for main-meal tags without calories', () => {
    expect(looksLikeFullMeal({ tags: ['dinner'] })).toBe(true);
    expect(looksLikeFullMeal({ tags: ['main'] })).toBe(true);
  });
  it('does not warn for light items', () => {
    expect(looksLikeFullMeal({ tags: ['snack'], nutrition: { calories: 180 } })).toBe(false);
    expect(looksLikeFullMeal({ tags: ['drink'] })).toBe(false);
    expect(looksLikeFullMeal({ tags: ['dessert'] })).toBe(false);
    expect(looksLikeFullMeal({ tags: [], nutrition: { calories: 300 } })).toBe(false);
    expect(looksLikeFullMeal(null)).toBe(false);
  });
});

describe('legacy drinks merge', () => {
  it('merges drinks into dinner, deduped, overflow to lunch', () => {
    const dinner = ['a', 'b', 'c', 'd', 'e', 'f'];
    const day = normalizeMealPlanDay({
      day: 'Monday',
      breakfast: [],
      lunch: ['x'],
      dinner,
      drinks: ['a', 'lassi', 'smoothie'],
      snacks: [],
    });
    expect(day.dinner).toEqual(dinner);
    expect(day.lunch).toEqual(['x', 'lassi', 'smoothie']);
    expect(day.drinks).toEqual([]);
  });
  it('merges into dinner when there is room', () => {
    const day = normalizeMealPlanDay({
      day: 'Monday',
      breakfast: [],
      lunch: [],
      dinner: ['curry'],
      drinks: ['lassi'],
      snacks: [],
    });
    expect(day.dinner).toEqual(['curry', 'lassi']);
    expect(day.drinks).toEqual([]);
  });
});
