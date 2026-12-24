import type { MealPlan, MealPlanDay, Recipe, DayName, Slot } from '@/types';
import type { MealPlanResponse } from '@/hooks/useAiPlanner';
import { DAYS_OF_WEEK } from '@/lib/week';
import { MEAL_SLOTS, normalizeMealPlanDay, slotItems } from '@/lib/mealPlanSlots';

const SLOT_TIMES: Record<Slot, { startHour: number; startMin: number; durationMin: number; emoji: string }> = {
  breakfast: { startHour: 8, startMin: 0, durationMin: 45, emoji: '🍳' },
  lunch: { startHour: 12, startMin: 30, durationMin: 45, emoji: '🥗' },
  dinner: { startHour: 18, startMin: 30, durationMin: 60, emoji: '🍽️' },
  drinks: { startHour: 15, startMin: 0, durationMin: 30, emoji: '🥤' },
  snacks: { startHour: 10, startMin: 30, durationMin: 30, emoji: '🍎' },
};

function formatIcsDate(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
}

function escapeIcsText(str: string): string {
  return str
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

export interface CalendarMealEvent {
  dayName: DayName;
  slot: Slot;
  title: string;
  recipe?: Recipe;
  recipeId?: string;
  description?: string;
  date: Date;
}

export function extractMealsFromPlan(
  plan: MealPlan | MealPlanResponse,
  baseDate?: Date | string
): CalendarMealEvent[] {
  const events: CalendarMealEvent[] = [];

  // weekStartDate is a calendar date (stored at UTC midnight): parse its
  // YYYY-MM-DD part as a LOCAL date. `new Date('2026-10-12T00:00:00Z')`
  // is Sunday evening in the Americas, which shifted every exported
  // meal a day earlier once local slot times were applied.
  const parseCalendarDate = (value: Date | string): Date => {
    if (typeof value === 'string') {
      const m = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    }
    const d = new Date(value);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  };
  let start: Date;
  if ('weekStartDate' in plan && plan.weekStartDate) {
    start = parseCalendarDate(plan.weekStartDate);
  } else if (baseDate) {
    start = parseCalendarDate(baseDate);
  } else {
    start = parseCalendarDate(new Date());
  }
  if (isNaN(start.getTime())) {
    start = parseCalendarDate(new Date());
  }
  const addLocalDays = (base: Date, days: number): Date => {
    const d = new Date(base);
    d.setDate(d.getDate() + days); // local calendar arithmetic (DST-safe)
    return d;
  };

  if ('strategy' in plan && 'days' in plan && Array.isArray(plan.days)) {
    // MealPlanResponse from AI planner
    plan.days.forEach((dayPlan) => {
      const dayIdx = DAYS_OF_WEEK.indexOf(dayPlan.day as DayName);
      const offsetDays = dayIdx >= 0 ? dayIdx : 0;
      const dayDate = addLocalDays(start, offsetDays);

      dayPlan.meals.forEach((meal) => {
        const rawSlot = meal.slot.toLowerCase();
        const slot: Slot =
          rawSlot === 'drink' || rawSlot === 'drinks'
            ? 'dinner'
            : (rawSlot as Slot) in SLOT_TIMES
              ? (rawSlot as Slot)
              : 'dinner';
        events.push({
          dayName: dayPlan.day as DayName,
          slot,
          title: meal.title,
          recipeId: meal.recipe_id,
          description: `Eco-score: ${Math.round((meal.eco_score ?? 0.8) * 100)}% · CO₂: ${(meal.co2_kg ?? 0.5).toFixed(1)} kg`,
          date: dayDate,
        });
      });
    });
  } else if ('days' in plan && Array.isArray(plan.days)) {
    // Database MealPlan
    (plan.days as MealPlanDay[]).map((d) => normalizeMealPlanDay(d)).forEach((dayPlan) => {
      const dayIdx = DAYS_OF_WEEK.indexOf(dayPlan.day);
      const offsetDays = dayIdx >= 0 ? dayIdx : 0;
      const dayDate = addLocalDays(start, offsetDays);

      MEAL_SLOTS.forEach((slot) => {
        slotItems(dayPlan[slot]).forEach((item) => {

        if (typeof item === 'object' && item !== null) {
          const recipe = item as Recipe;
          events.push({
            dayName: dayPlan.day,
            slot,
            title: recipe.title,
            recipe,
            recipeId: recipe.id ?? (recipe as { _id?: string })._id,
            description: recipe.description,
            date: dayDate,
          });
        } else if (typeof item === 'string') {
          events.push({
            dayName: dayPlan.day,
            slot,
            title: `Scheduled ${slot.toUpperCase()}`,
            recipeId: item,
            date: dayDate,
          });
        }
        });
      });
    });
  }

  return events;
}

export function generateIcsString(
  plan: MealPlan | MealPlanResponse,
  baseDate?: Date | string
): string {
  const events = extractMealsFromPlan(plan, baseDate);
  const nowStr = formatIcsDate(new Date());

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//MealMate.ai//Weekly Meal Planner//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:MealMate Weekly Plan',
  ];

  events.forEach((ev, idx) => {
    const timing = SLOT_TIMES[ev.slot] ?? SLOT_TIMES.dinner;
    const start = new Date(ev.date);
    start.setHours(timing.startHour, timing.startMin, 0, 0);

    const end = new Date(start.getTime() + timing.durationMin * 60 * 1000);

    const slotLabel = ev.slot.charAt(0).toUpperCase() + ev.slot.slice(1);
    const summary = `${timing.emoji} ${slotLabel}: ${ev.title}`;

    let desc = ev.description ? `${ev.description}\n\n` : '';
    if (ev.recipe) {
      if (ev.recipe.prepTime || ev.recipe.cookTime) {
        desc += `⏱️ Prep: ${ev.recipe.prepTime ?? 0}m | Cook: ${ev.recipe.cookTime ?? 0}m\n`;
      }
      if (ev.recipe.nutrition?.calories) {
        const protein =
          ev.recipe.nutrition.protein != null
            ? ` | Protein: ${ev.recipe.nutrition.protein} g`
            : '';
        desc += `🔥 Calories: ${ev.recipe.nutrition.calories} kcal${protein}\n`;
      }
      if (ev.recipe.ingredients && ev.recipe.ingredients.length > 0) {
        desc += `\n🛒 Ingredients:\n` + ev.recipe.ingredients.map((i) => `• ${i.name} (${i.quantity ?? ''} ${i.unit ?? ''})`).join('\n') + '\n';
      }
    }
    if (ev.recipeId) {
      desc += `\n🔗 View Recipe: https://mealmate-ai-three.vercel.app/recipes/${ev.recipeId}`;
    }

    lines.push(
      'BEGIN:VEVENT',
      `UID:mealmate-${Date.now()}-${idx}-${start.getTime()}@mealmate-ai-three.vercel.app`,
      `DTSTAMP:${nowStr}`,
      `DTSTART:${formatIcsDate(start)}`,
      `DTEND:${formatIcsDate(end)}`,
      `SUMMARY:${escapeIcsText(summary)}`,
      `DESCRIPTION:${escapeIcsText(desc)}`,
      'LOCATION:Home Kitchen',
      'STATUS:CONFIRMED',
      'END:VEVENT'
    );
  });

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

export function downloadPlanIcs(
  plan: MealPlan | MealPlanResponse,
  baseDate?: Date | string,
  filename?: string
): void {
  const icsData = generateIcsString(plan, baseDate);
  const blob = new Blob([icsData], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename ?? `mealmate-plan-${new Date().toISOString().slice(0, 10)}.ics`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function getGoogleCalendarUrl(event: {
  title: string;
  details?: string;
  location?: string;
  start: Date;
  end: Date;
}): string {
  const base = 'https://calendar.google.com/calendar/render?action=TEMPLATE';
  const startStr = formatIcsDate(event.start);
  const endStr = formatIcsDate(event.end);
  const params = new URLSearchParams({
    text: event.title,
    dates: `${startStr}/${endStr}`,
    details: event.details || '',
    location: event.location || 'Kitchen',
  });
  return `${base}&${params.toString()}`;
}
