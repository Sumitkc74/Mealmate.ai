import { describe, it, expect, beforeEach } from 'vitest';
import {
  buildWeekTemplate,
  loadWeekTemplate,
  saveWeekTemplate,
  templateDayAsMealPlanDay,
  templateMealCount,
  weekTemplateKey,
} from '@/lib/plannerTemplate';
import { copyDayIntoDays } from '@/lib/plannerCopyLock';
import { emptyMealPlanDay } from '@/lib/mealPlanSlots';
import { DAYS_OF_WEEK } from '@/lib/week';
import type { MealPlanDay } from '@/types';

function displayedWith(mondayDinner: string[]) {
  return DAYS_OF_WEEK.map((day) => ({
    day,
    dayDoc: {
      ...emptyMealPlanDay(day),
      dinner: day === 'Monday' ? mondayDinner : [],
    } as MealPlanDay,
  }));
}

describe('plannerTemplate', () => {
  beforeEach(() => localStorage.clear());

  it('builds a template from the displayed 7 days by weekday', () => {
    const t = buildWeekTemplate(displayedWith(['r1', 'r2']), '2026-12-21T00:00:00Z');
    expect(t.days).toHaveLength(7);
    expect(templateMealCount(t)).toBe(2);
    expect(templateDayAsMealPlanDay(t, 'Monday').dinner).toEqual(['r1', 'r2']);
    expect(templateDayAsMealPlanDay(t, 'Tuesday').dinner).toEqual([]);
  });

  it('saves and loads scoped per account', () => {
    const t = buildWeekTemplate(displayedWith(['r1']));
    expect(saveWeekTemplate('u1', t)).toBe(true);
    expect(loadWeekTemplate('u1')?.days[0]?.slots.dinner).toEqual(['r1']);
    // Another account (or guest) on this browser does not see it.
    expect(loadWeekTemplate('u2')).toBeNull();
    expect(loadWeekTemplate(null)).toBeNull();
    expect(weekTemplateKey(null)).not.toBe(weekTemplateKey('u1'));
  });

  it('returns null for corrupt or wrong-shaped storage', () => {
    localStorage.setItem(weekTemplateKey('u1'), 'not json');
    expect(loadWeekTemplate('u1')).toBeNull();
    localStorage.setItem(
      weekTemplateKey('u1'),
      JSON.stringify({ savedAt: 'x', days: [{ day: 'Funday', slots: {} }] })
    );
    expect(loadWeekTemplate('u1')).toBeNull();
  });

  it('template and copy-day carry servings to cook for copied meals only', () => {
    const displayed = displayedWith(['r1', 'r2']);
    displayed[0]!.dayDoc.portions = { dinner: { r1: 2, r2: 3 } };
    const t = buildWeekTemplate(displayed, '2026-12-21T00:00:00Z');
    expect(saveWeekTemplate('u1', t)).toBe(true);
    const loaded = loadWeekTemplate('u1');
    expect(templateDayAsMealPlanDay(loaded!, 'Monday').portions).toEqual({
      dinner: { r1: 2, r2: 3 },
    });
    // r1 already on target with its own portions (5): stays 5.
    // r2 copied: carries 3.
    const target = DAYS_OF_WEEK.map((day) => ({
      ...emptyMealPlanDay(day),
      dinner: day === 'Monday' ? ['r1'] : [],
      ...(day === 'Monday' ? { portions: { dinner: { r1: 5 } } } : {}),
    }));
    const result = copyDayIntoDays(templateDayAsMealPlanDay(loaded!, 'Monday'), target, 'Monday');
    expect(result.days.find((d) => d.day === 'Monday')?.portions).toEqual({
      dinner: { r1: 5, r2: 3 },
    });
  });

  it('applying merges into a day adding only what is missing', () => {
    const t = buildWeekTemplate(displayedWith(['r1', 'r2']));
    const target = DAYS_OF_WEEK.map((day) => ({
      ...emptyMealPlanDay(day),
      dinner: day === 'Monday' ? ['r1'] : [],
    }));
    const result = copyDayIntoDays(templateDayAsMealPlanDay(t, 'Monday'), target, 'Monday');
    expect(result.copied).toBe(1);
    expect(result.skipped).toBe(1);
    expect(result.days.find((d) => d.day === 'Monday')?.dinner).toEqual(['r1', 'r2']);
  });
});
