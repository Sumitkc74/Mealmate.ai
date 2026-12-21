import {
  MealPlan,
  DAYS_OF_WEEK,
  MEAL_PLAN_SLOTS,
  MEAL_PLAN_POPULATE_PATHS,
  type DayOfWeek,
} from '../models/MealPlan';
import type { IRecipe, INutrition } from '../models/Recipe';
import { AppError } from '../utils/AppError';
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

function addNutrition(target: Required<INutrition>, source: INutrition | undefined): void {
  if (!source) return;
  for (const k of NUTRIENT_KEYS) {
    target[k] += source[k] ?? 0;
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
    'title nutrition'
  );
  if (!plan) throw AppError.notFound('Meal plan not found');

  const perDay: Record<DayOfWeek, Required<INutrition>> = Object.fromEntries(
    DAYS_OF_WEEK.map((d) => [d, emptyNutrition()])
  ) as Record<DayOfWeek, Required<INutrition>>;

  const total = emptyNutrition();
  let plannedDays = 0;
  let mealsPlanned = 0;
  let mealsMissingNutrition = 0;

  for (const dayPlan of plan.days) {
    const dayBucket = perDay[dayPlan.day];
    // Every item in every slot box counts, drinks included. The
    // wrap also covers a legacy single populated value.
    const seen = new Set<string>();
    const recipes = (
      MEAL_PLAN_SLOTS.flatMap((slot) => {
        const value = dayPlan[slot] as unknown as IRecipe | IRecipe[] | undefined;
        return value ? (Array.isArray(value) ? value : [value]) : [];
      }).filter(Boolean) as IRecipe[]
    ).filter((r) => {
      const id = String((r as { _id?: unknown })._id ?? '');
      if (!id) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });

    if (recipes.length > 0) plannedDays += 1;
    for (const r of recipes) {
      mealsPlanned += 1;
      // Missing nutrition is not zero nutrition: count it so the client
      // can warn that totals/averages understate the plan.
      const n = r.nutrition;
      if (
        !n ||
        n.calories === undefined ||
        n.protein === undefined ||
        n.carbs === undefined ||
        n.fat === undefined
      ) {
        mealsMissingNutrition += 1;
      }
      addNutrition(dayBucket, r.nutrition);
      addNutrition(total, r.nutrition);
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
    mealsMissingNutrition,
    complete: mealsMissingNutrition === 0,
    average: round(
      Object.fromEntries(
        NUTRIENT_KEYS.map((k) => [k, plannedDays > 0 ? total[k] / plannedDays : 0])
      ) as Required<INutrition>
    ),
    days,
  });
});
