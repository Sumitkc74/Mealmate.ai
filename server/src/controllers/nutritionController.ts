import {
  MealPlan,
  DAYS_OF_WEEK,
  MEAL_PLAN_SLOTS,
  MEAL_PLAN_POPULATE_PATHS,
  effectivePortions,
  type DayOfWeek,
  type MealPlanSlot,
} from '../models/MealPlan';
import type { IRecipe, INutrition } from '../models/Recipe';
import { AppError } from '../utils/AppError';
import { User } from '../models/User';
import { asyncHandler } from '../utils/asyncHandler';

const NUTRIENT_KEYS: Array<keyof INutrition> = [
  'calories',
  'protein',
  'carbs',
  'fat',
  'fiber',
  'sugar',
  'sodium',
];

function emptyNutrition(): Required<INutrition> {
  return { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0, sugar: 0, sodium: 0 };
}

function addNutrition(
  target: Required<INutrition>,
  source: INutrition | undefined,
  servings: number
): void {
  if (!source) return;
  for (const k of NUTRIENT_KEYS) {
    target[k] += (source[k] ?? 0) * servings;
  }
}

function round(n: Required<INutrition>): Required<INutrition> {
  return Object.fromEntries(
    NUTRIENT_KEYS.map((k) => [k, Math.round(n[k] * 10) / 10])
  ) as Required<INutrition>;
}

export const getWeeklyNutrition = asyncHandler<{ id: string }>(async (req, res) => {
  if (!req.user) throw AppError.unauthorized();

  const plan = await MealPlan.findOne({ _id: req.params.id, user: req.user.sub }).populate(
    MEAL_PLAN_POPULATE_PATHS,
    'title nutrition servings'
  );
  if (!plan) throw AppError.notFound('Meal plan not found');
  const householdSize = (await User.findById(req.user.sub))?.householdSize;

  const perDay: Record<DayOfWeek, Required<INutrition>> = Object.fromEntries(
    DAYS_OF_WEEK.map((d) => [d, emptyNutrition()])
  ) as Record<DayOfWeek, Required<INutrition>>;

  const total = emptyNutrition();
  let plannedDays = 0;
  let mealsPlanned = 0;
  let servingsPlanned = 0;
  let mealsMissingNutrition = 0;
  const missingMeals: Array<{
    title: string;
    day: string;
    slot: string;
    missingFields: string[];
  }> = [];

  for (const dayPlan of plan.days) {
    const dayBucket = perDay[dayPlan.day];
    // Recipe nutrition is per serving; a planned meal contributes
    // per-serving nutrition x portions (servings to cook, default the
    // recipe's own servings) — the household total for what is cooked,
    // not a per-person figure. Every occurrence counts at its own
    // portions; only a legacy drinks item already present in a meal
    // box is deduped (reads merge drinks into dinner).
    const visibleIds = new Set<string>();
    const occurrences: Array<{ recipe: IRecipe; slot: MealPlanSlot }> = [];
    for (const slot of MEAL_PLAN_SLOTS) {
      const value = dayPlan[slot] as unknown as IRecipe | IRecipe[] | undefined;
      const items = value ? (Array.isArray(value) ? value : [value]) : [];
      for (const recipe of items) {
        if (!recipe) continue;
        const id = String((recipe as { _id?: unknown })._id ?? '');
        if (slot === 'drinks' && id && visibleIds.has(id)) continue;
        if (slot !== 'drinks' && id) visibleIds.add(id);
        occurrences.push({ recipe, slot });
      }
    }

    if (occurrences.length > 0) plannedDays += 1;
    for (const { recipe: r, slot } of occurrences) {
      mealsPlanned += 1;
      const id = String((r as { _id?: unknown })._id ?? '');
      const servings = effectivePortions(dayPlan.portions?.[slot]?.[id], r.servings, householdSize);
      servingsPlanned += servings;
      // Missing nutrition is not zero nutrition: count it so the client
      // can warn that totals/averages understate the plan.
      const n = r.nutrition;
      const missingFields = (['calories', 'protein', 'carbs', 'fat'] as const).filter(
        (field) => typeof n?.[field] !== 'number' || !Number.isFinite(n[field])
      );
      if (missingFields.length > 0) {
        mealsMissingNutrition += 1;
        missingMeals.push({
          title: r.title?.trim() || 'Unnamed planned meal',
          day: dayPlan.day,
          slot,
          missingFields,
        });
      }
      addNutrition(dayBucket, r.nutrition, servings);
      addNutrition(total, r.nutrition, servings);
    }
  }

  const days = DAYS_OF_WEEK.map((d) => ({ day: d, nutrition: round(perDay[d]) }));
  res.json({
    success: true,
    mealPlanId: plan._id,
    weekStartDate: plan.weekStartDate,
    total: round(total),
    // Per PLANNED day, not per calendar day: dividing a 3-day plan by 7
    // understated every daily average.
    plannedDays,
    mealsPlanned,
    servingsPlanned,
    mealsMissingNutrition,
    // Which recipes are missing what, so totals can be labelled
    // incomplete (they may be lower than the real amounts).
    missingMeals,
    complete: mealsMissingNutrition === 0,
    units: {
      calories: 'kcal',
      protein: 'g',
      carbs: 'g',
      fat: 'g',
      fiber: 'g',
      sugar: 'g',
      sodium: 'mg',
    },
    average: round(
      Object.fromEntries(
        NUTRIENT_KEYS.map((k) => [k, plannedDays > 0 ? total[k] / plannedDays : 0])
      ) as Required<INutrition>
    ),
    days,
  });
});
