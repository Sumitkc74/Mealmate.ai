import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
const NutritionCharts = lazy(() =>
  import('@/components/nutrition/NutritionCharts').then((m) => ({
    default: m.NutritionCharts,
  }))
);
import { useMealPlans } from '@/hooks/useMealPlans';
import { useWeeklyNutrition } from '@/hooks/useNutrition';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { computeGuestWeeklyNutrition } from '@/lib/guestPlan';
import { MEAL_SLOTS, normalizeMealPlan, slotItems } from '@/lib/mealPlanSlots';
import { Skeleton } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { Link } from 'react-router-dom';
import { addDays, formatWeekRange, toIsoDate, todayIsoLocal } from '@/lib/week';
import { MedicalDisclaimerBanner } from '@/components/ui/MedicalDisclaimerBanner';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { extractErrorMessage } from '@/lib/api';

export function NutritionPage() {
  usePageMetadata({
    title: 'Nutrition & Macronutrient Analytics | MealMate',
    description:
      'Analyze weekly calorie, protein, carbohydrate, and fat breakdowns calculated directly from your scheduled meal plans with MealMate nutrition analytics.',
  });

  const isAuthed = useAuthStore((s) => Boolean(s.user));
  const {
    data: serverPlans,
    isLoading: loadingPlans,
    isError: plansIsError,
    error: plansError,
    refetch: refetchPlans,
    isFetching: plansFetching,
  } = useMealPlans(isAuthed);
  // Guests read their local plans and compute nutrition in the browser from
  // the stored per-recipe values (no AI estimate, no API call).
  const guestPlans = useGuestStore((s) => s.mealPlans);
  const rawPlans = isAuthed ? serverPlans : guestPlans;
  // One entry per week in the selector (duplicate local plans for the
  // same week collapse to the one with the most meals planned).
  const plans = useMemo(() => {
    if (!rawPlans) return rawPlans;
    const byWeek = new Map<string, (typeof rawPlans)[number]>();
    const count = (p: (typeof rawPlans)[number]) =>
      normalizeMealPlan(p).days.reduce(
        (n, d) => n + MEAL_SLOTS.reduce((m, slot) => m + slotItems(d[slot]).length, 0),
        0
      );
    for (const p of rawPlans) {
      const key = toIsoDate(new Date(p.weekStartDate));
      const existing = byWeek.get(key);
      if (!existing || count(p) > count(existing)) byWeek.set(key, p);
    }
    return [...byWeek.values()];
  }, [rawPlans]);
  const [planId, setPlanId] = useState<string>('');

  // Default to the most recent plan when plans first load.
  useEffect(() => {
    if (!planId && plans && plans.length > 0 && plans[0]) setPlanId(plans[0].id);
  }, [plans, planId]);

  const {
    data: serverNutrition,
    isLoading: serverLoadingNutrition,
    isError: nutritionIsError,
    error: nutritionError,
    refetch: refetchNutrition,
    isFetching: nutritionFetching,
  } = useWeeklyNutrition(isAuthed ? planId || undefined : undefined);
  const selectedPlan = plans?.find((p) => p.id === planId);
  const guestNutrition = useMemo(
    () => (!isAuthed && selectedPlan ? computeGuestWeeklyNutrition(selectedPlan) : null),
    [isAuthed, selectedPlan]
  );
  // Guest nutrition is computed in lib/guestPlan (average over 7); the
  // page recomputes the per-planned-day average and completeness from
  // the selected plan's slots so guests get the same figures as the API.
  const guestAdjusted = useMemo(() => {
    if (isAuthed || !guestNutrition || !selectedPlan) return guestNutrition;
    let plannedDays = 0;
    let mealsPlanned = 0;
    let mealsMissingNutrition = 0;
    for (const d of normalizeMealPlan(selectedPlan).days) {
      const items = MEAL_SLOTS.flatMap((slot) => slotItems(d[slot]));
      if (items.length > 0) plannedDays += 1;
      for (const slot of items) {
        mealsPlanned += 1;
        const n =
          slot && typeof slot === 'object'
            ? (slot as { nutrition?: Record<string, number | undefined> }).nutrition
            : undefined;
        if (
          !n ||
          n.calories === undefined ||
          n.protein === undefined ||
          n.carbs === undefined ||
          n.fat === undefined
        ) {
          mealsMissingNutrition += 1;
        }
      }
    }
    const t = guestNutrition.total;
    const div = plannedDays > 0 ? plannedDays : 1;
    return {
      ...guestNutrition,
      plannedDays,
      mealsPlanned,
      mealsMissingNutrition,
      complete: mealsMissingNutrition === 0,
      average: {
        calories: plannedDays ? t.calories / div : 0,
        protein: plannedDays ? t.protein / div : 0,
        carbs: plannedDays ? t.carbs / div : 0,
        fat: plannedDays ? t.fat / div : 0,
        fiber: plannedDays ? t.fiber / div : 0,
        sugar: plannedDays ? t.sugar / div : 0,
        sodium: plannedDays ? t.sodium / div : 0,
      },
    };
  }, [isAuthed, guestNutrition, selectedPlan]);
  const nutrition = isAuthed ? serverNutrition : guestAdjusted;
  const loadingNutrition = isAuthed ? serverLoadingNutrition : false;

  // Daily breakdown: the seven days from today, with dates, pulled
  // from whichever week plans cover them.
  const rollingDays = useMemo(() => {
    const today = todayIsoLocal();
    return Array.from({ length: 7 }, (_, i) => {
      const date = addDays(new Date(`${today}T00:00:00Z`), i);
      const iso = toIsoDate(date);
      const dayName = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][date.getUTCDay()]!;
      const total = { calories: 0, protein: 0, carbs: 0, fat: 0 };
      for (const p of plans ?? []) {
        const monday = toIsoDate(new Date(p.weekStartDate));
        const offset = Math.round(
          (Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${monday}T00:00:00Z`)) / 86_400_000
        );
        if (offset < 0 || offset > 6) continue;
        const dayDoc = normalizeMealPlan(p).days.find((d) => d.day === dayName);
        if (!dayDoc) continue;
        for (const item of MEAL_SLOTS.flatMap((slot) => slotItems(dayDoc[slot]))) {
          const n =
            item && typeof item === 'object'
              ? (item as { nutrition?: Record<string, number | undefined> }).nutrition
              : undefined;
          if (!n) continue;
          total.calories += n.calories ?? 0;
          total.protein += n.protein ?? 0;
          total.carbs += n.carbs ?? 0;
          total.fat += n.fat ?? 0;
        }
      }
      return { iso, dayName, date, nutrition: total };
    });
  }, [plans]);

  const chartData = rollingDays.map((d) => ({
    day: `${d.dayName.slice(0, 3)} ${d.date.getUTCDate()}`,
    Calories: Math.round(d.nutrition.calories),
    Protein: Math.round(d.nutrition.protein),
    Carbs: Math.round(d.nutrition.carbs),
    Fat: Math.round(d.nutrition.fat),
  }));

  if (loadingPlans) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-8 w-1/2" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (isAuthed && plansIsError && !plans) {
    return (
      <EmptyState
        title="Meal plans could not be loaded"
        description={`${extractErrorMessage(plansError, 'Could not load meal plans.')} This is a loading error, not an empty account.`}
        action={
          <Button type="button" loading={plansFetching} onClick={() => void refetchPlans()}>
            Retry
          </Button>
        }
      />
    );
  }

  if (!plans || plans.length === 0) {
    return (
      <EmptyState
        title="No meal plans yet"
        description="Create a plan and assign some recipes to see weekly nutrition."
        action={
          <Link
            to="/planner"
            className="inline-flex min-h-[44px] items-center rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-canvas transition-colors hover:bg-brand-700"
          >
            Open planner
          </Link>
        }
      />
    );
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-serif text-3xl font-semibold text-ink">Nutrition</h1>
          <p className="mt-1 text-sm text-ink-soft">A simple weekly view of the meals you planned.</p>
        </div>
        <select
          name="nutrition-plan"
          value={planId}
          onChange={(e) => setPlanId(e.target.value)}
          className="h-11 rounded-full border border-line-strong bg-card px-3 text-base font-medium sm:text-sm text-ink focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
          aria-label="Select meal plan"
        >
          {plans.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name ?? formatWeekRange(new Date(p.weekStartDate))}
            </option>
          ))}
        </select>
      </header>

      <MedicalDisclaimerBanner compact />

      {isAuthed && plansIsError && (
        <Alert variant="error">
          {extractErrorMessage(plansError, 'Could not refresh meal plans.')}{' '}
          <Button type="button" size="sm" variant="secondary" loading={plansFetching} onClick={() => void refetchPlans()}>
            Retry
          </Button>
        </Alert>
      )}

      {!isAuthed && (
        <div className="rounded-xl border border-line bg-card px-4 py-3 text-sm text-ink-soft">
          Guest view — these numbers come from the nutrition saved on your
          recipes, computed in this browser. Sign in for AI nutrition
          estimates.
        </div>
      )}

      {isAuthed && nutritionIsError && !nutrition ? (
        <EmptyState
          title="Nutrition could not be loaded"
          description={`${extractErrorMessage(nutritionError, 'Could not load nutrition.')} This is a loading error, not zero nutrition.`}
          action={
            <Button type="button" loading={nutritionFetching} onClick={() => void refetchNutrition()}>
              Retry
            </Button>
          }
        />
      ) : loadingNutrition || !nutrition ? (
        <div className="space-y-6" aria-hidden>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-28 w-full" />
            ))}
          </div>
          <Skeleton className="h-64 w-full" />
          <Skeleton className="h-80 w-full" />
        </div>
      ) : (
        <>
          {isAuthed && nutritionIsError && (
            <Alert variant="error">
              {extractErrorMessage(nutritionError, 'Could not refresh nutrition.')}{' '}
              <Button type="button" size="sm" variant="secondary" loading={nutritionFetching} onClick={() => void refetchNutrition()}>
                Retry
              </Button>
            </Alert>
          )}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <SummaryCard label="Calories / planned day" value={nutrition.average.calories} unit="kcal" />
            <SummaryCard label="Protein / planned day" value={nutrition.average.protein} unit="g" />
            <SummaryCard label="Carbs / planned day" value={nutrition.average.carbs} unit="g" />
            <SummaryCard label="Fat / planned day" value={nutrition.average.fat} unit="g" />
          </div>
          <p className="text-sm text-ink-soft">
            Averages are per planned day
            {nutrition.plannedDays !== undefined
              ? ` (${nutrition.plannedDays} of 7 days planned)`
              : ''}
            .
          </p>
          {(nutrition.mealsMissingNutrition ?? 0) > 0 && (
            <div
              role="alert"
              className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
            >
              Incomplete nutrition data: {nutrition.mealsMissingNutrition} of{' '}
              {nutrition.mealsPlanned} planned meals have no (or partial)
              nutrition values, so these totals and averages understate the
              plan — missing values are not really zero.
            </div>
          )}
          <p className="text-sm text-ink-soft">
            Week total: {Math.round(nutrition.total.calories)} kcal ·{' '}
            {Math.round(nutrition.total.protein)} g protein ·{' '}
            {Math.round(nutrition.total.carbs)} g carbs ·{' '}
            {Math.round(nutrition.total.fat)} g fat
          </p>

          <Suspense fallback={<Skeleton className="h-64 w-full" />}>
            <NutritionCharts chartData={chartData ?? []} />
          </Suspense>

          <section className="rounded-2xl border border-line bg-card p-5 shadow-soft">
            <h2 className="font-serif text-lg font-semibold text-ink">Daily breakdown</h2>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase text-ink-mute">
                    <th className="py-2 font-semibold">Day</th>
                    <th className="py-2 font-semibold">Calories</th>
                    <th className="py-2 font-semibold">Protein</th>
                    <th className="py-2 font-semibold">Carbs</th>
                    <th className="py-2 font-semibold">Fat</th>
                  </tr>
                </thead>
                <tbody>
                  {rollingDays.map((d) => (
                    <tr key={d.iso} className="border-t border-line">
                      <td className="py-2 font-medium text-ink">
                        {d.dayName}{' '}
                        <span className="text-ink-mute">
                          {d.date.toLocaleDateString(undefined, {
                            month: 'short',
                            day: 'numeric',
                            timeZone: 'UTC',
                          })}
                        </span>
                      </td>
                      <td className="py-2 text-ink-soft">{Math.round(d.nutrition.calories)}</td>
                      <td className="py-2 text-ink-soft">{Math.round(d.nutrition.protein)} g</td>
                      <td className="py-2 text-ink-soft">{Math.round(d.nutrition.carbs)} g</td>
                      <td className="py-2 text-ink-soft">{Math.round(d.nutrition.fat)} g</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

interface SummaryCardProps {
  label: string;
  value: number;
  unit: string;
}

function SummaryCard({ label, value, unit }: SummaryCardProps) {
  return (
    <div className="rounded-2xl border border-line bg-card p-5 shadow-soft">
      <p className="text-xs uppercase tracking-wide text-ink-mute">{label}</p>
      <p className="mt-1 font-serif text-2xl font-semibold text-ink">
        {Math.round(value)}
        <span className="ml-1 text-sm font-normal text-ink-mute">{unit}</span>
      </p>
    </div>
  );
}
