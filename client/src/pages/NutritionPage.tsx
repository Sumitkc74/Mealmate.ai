import { lazy, Suspense, useMemo, useState } from 'react';
const NutritionCharts = lazy(() =>
  import('@/components/nutrition/NutritionCharts').then((m) => ({
    default: m.NutritionCharts,
  }))
);
import { useMealPlans } from '@/hooks/useMealPlans';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import {
  MEAL_SLOTS,
  effectivePortions,
  normalizeMealPlan,
  slotItems,
} from '@/lib/mealPlanSlots';
import { Skeleton } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { Link } from 'react-router-dom';
import { addDays, formatWeekRange, toIsoDate, todayIsoLocal } from '@/lib/week';
import { MedicalDisclaimerBanner } from '@/components/ui/MedicalDisclaimerBanner';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { extractErrorMessage } from '@/lib/api';
import {
  NUTRITION_RANGES,
  nutritionRangeStart,
  type NutritionRangeKind,
} from '@/lib/nutritionRange';
import { missingNutritionFields } from '@/lib/nutritionCompleteness';
import { cookedNutritionForRange } from '@/lib/cookedNutrition';

export function NutritionPage() {
  usePageMetadata({
    title: 'Nutrition | MealMate',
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
  // Guests read their local plans; signed-in plans arrive with each
  // recipe's nutrition populated. Either way the figures below are
  // computed in the browser from the plans list, for the seven days
  // the user picks (next 7 days by default, like the planner).
  const guestPlans = useGuestStore((s) => s.mealPlans);
  const guestHistory = useGuestStore((s) => s.cookingHistory);
  const guestHouseholdSize = useGuestStore((s) => s.householdSize);
  const profileHouseholdSize = useAuthStore((s) => s.user?.householdSize);
  const profileHistory = useAuthStore((s) => s.user?.cookingHistory);
  const householdSize = isAuthed ? profileHouseholdSize : guestHouseholdSize;
  const rawPlans = isAuthed ? serverPlans : guestPlans;
  // Duplicate local plans for the same week collapse to the one with
  // the most meals planned, so a day is never counted twice.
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

  const today = useMemo(() => new Date(`${todayIsoLocal()}T00:00:00Z`), []);
  const [rangeKind, setRangeKind] = useState<NutritionRangeKind>('next7');
  const rangeStart = useMemo(
    () => nutritionRangeStart(rangeKind, today),
    [rangeKind, today]
  );
  const rangeLabel = formatWeekRange(rangeStart);
  const rangeDescription =
    NUTRITION_RANGES.find((r) => r.value === rangeKind)?.description ?? '';

  // The seven chosen days, with dates, pulled from whichever week
  // plans cover them. Nutrition values are per serving; each planned
  // meal counts per-serving x portions (servings to cook, default the
  // recipe's servings) — the household total for what is cooked.
  const rangeDays = useMemo(() => {
    return Array.from({ length: 7 }, (_, i) => {
      const date = addDays(rangeStart, i);
      const iso = toIsoDate(date);
      const dayName = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][date.getUTCDay()]!;
      const total = { calories: 0, protein: 0, carbs: 0, fat: 0 };
      let mealsPlanned = 0;
      const missingMeals: {
        title: string;
        dayName: string;
        slot: string;
        missingFields: string[];
      }[] = [];
      for (const p of plans ?? []) {
        const monday = toIsoDate(new Date(p.weekStartDate));
        const offset = Math.round(
          (Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${monday}T00:00:00Z`)) / 86_400_000
        );
        if (offset < 0 || offset > 6) continue;
        const dayDoc = normalizeMealPlan(p).days.find((d) => d.day === dayName);
        if (!dayDoc) continue;
        for (const slot of MEAL_SLOTS) {
          for (const item of slotItems(dayDoc[slot])) {
            mealsPlanned += 1;
            const recipe =
              item && typeof item === 'object'
                ? (item as {
                    title?: string;
                    nutrition?: Record<string, number | undefined>;
                  })
                : undefined;
            const n = recipe?.nutrition;
            const missingFields = missingNutritionFields(n);
            if (missingFields.length > 0) {
              missingMeals.push({
                title: recipe?.title?.trim() || 'Unnamed planned meal',
                dayName,
                slot,
                missingFields,
              });
            }
            if (!n) continue;
            const servings = effectivePortions(dayDoc, slot, item, householdSize);
            total.calories += (n.calories ?? 0) * servings;
            total.protein += (n.protein ?? 0) * servings;
            total.carbs += (n.carbs ?? 0) * servings;
            total.fat += (n.fat ?? 0) * servings;
          }
        }
      }
      return { iso, dayName, date, nutrition: total, mealsPlanned, missingMeals };
    });
  }, [plans, rangeStart, householdSize]);

  // Summary figures come from the same chosen range as the daily
  // breakdown, so the cards, totals, and table always agree.
  const nutrition = useMemo(() => {
    const total = { calories: 0, protein: 0, carbs: 0, fat: 0 };
    let plannedDays = 0;
    let mealsPlanned = 0;
    const missingMeals = rangeDays.flatMap((d) => d.missingMeals);
    for (const d of rangeDays) {
      total.calories += d.nutrition.calories;
      total.protein += d.nutrition.protein;
      total.carbs += d.nutrition.carbs;
      total.fat += d.nutrition.fat;
      if (d.mealsPlanned > 0) plannedDays += 1;
      mealsPlanned += d.mealsPlanned;
    }
    const div = plannedDays > 0 ? plannedDays : 1;
    return {
      total,
      plannedDays,
      mealsPlanned,
      missingMeals,
      mealsMissingNutrition: missingMeals.length,
      average: {
        calories: plannedDays ? total.calories / div : 0,
        protein: plannedDays ? total.protein / div : 0,
        carbs: plannedDays ? total.carbs / div : 0,
        fat: plannedDays ? total.fat / div : 0,
      },
    };
  }, [rangeDays]);

  // Cooked = marked cooked in history during the same 7 days. This is
  // deliberately separate from the planned totals above.
  const cooked = useMemo(
    () =>
      cookedNutritionForRange(
        isAuthed ? (profileHistory ?? []) : guestHistory,
        toIsoDate(rangeStart),
        toIsoDate(addDays(rangeStart, 7))
      ),
    [isAuthed, profileHistory, guestHistory, rangeStart]
  );

  const chartData = rangeDays.map((d) => ({
    day: `${d.dayName.slice(0, 3)} ${d.date.getUTCDate()}`,
    Calories: Math.round(d.nutrition.calories),
    Protein: Math.round(d.nutrition.protein),
    Carbs: Math.round(d.nutrition.carbs),
    Fat: Math.round(d.nutrition.fat),
  }));

  if (loadingPlans) {
    return (
      <div className="space-y-3" role="status" aria-busy="true" aria-label="Loading nutrition">
        <span className="sr-only">Loading nutrition…</span>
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
        description="Add recipes to the meal boxes in the planner to see nutrition here."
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
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-serif text-3xl font-semibold text-ink">Nutrition</h1>
          <p className="mt-1 text-sm text-ink-soft">{rangeDescription}</p>
        </div>
        <span className="inline-flex min-h-[44px] items-center rounded-full border border-line-strong bg-card px-4 text-sm font-medium text-ink">
          {rangeLabel}
        </span>
      </header>

      <div
        role="group"
        aria-label="Nutrition date range"
        className="flex flex-wrap gap-2.5"
      >
        {NUTRITION_RANGES.map((r) => {
          const selected = r.value === rangeKind;
          return (
            <button
              key={r.value}
              type="button"
              aria-pressed={selected}
              onClick={() => setRangeKind(r.value)}
              className={`inline-flex min-h-[44px] items-center rounded-full border px-4 text-sm font-medium transition ${
                selected
                  ? 'border-ink bg-ink text-canvas'
                  : 'border-line bg-card text-ink-soft hover:text-ink'
              }`}
            >
              {r.label}
            </button>
          );
        })}
      </div>

      <p className="text-sm text-ink-soft">
        Each meal counts all the servings you plan to cook, using the nutrition per serving saved on its recipe. Totals are estimates for all servings together, not per person. Meals with missing nutrition are listed below; their missing values count as zero, so totals may be lower than the real amounts.
      </p>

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
        <div className="rounded-xl border border-line bg-card px-4 py-3.5 text-sm text-ink-soft">
          Guest view — totals use the nutrition saved on your recipes.
        </div>
      )}

      {nutrition.plannedDays === 0 ? (
        <EmptyState
          title="No meals planned for these seven days"
          description={`Nothing is planned for ${rangeLabel} yet. Add meals in the planner to see nutrition here.`}
          action={
            <Link
              to="/planner"
              className="inline-flex min-h-[44px] items-center rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-canvas transition-colors hover:bg-brand-700"
            >
              Open planner
            </Link>
          }
        />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <SummaryCard label="Calories / planned day" value={nutrition.average.calories} unit="kcal" />
            <SummaryCard label="Protein / planned day" value={nutrition.average.protein} unit="g" />
            <SummaryCard label="Carbs / planned day" value={nutrition.average.carbs} unit="g" />
            <SummaryCard label="Fat / planned day" value={nutrition.average.fat} unit="g" />
          </div>
          <p className="text-sm text-ink-soft">
            Averages are per planned day ({nutrition.plannedDays} of 7 days
            planned), for all servings cooked that day.
            {nutrition.mealsMissingNutrition > 0 &&
              ' These averages are incomplete — see the missing meals below.'}
          </p>
          {nutrition.mealsMissingNutrition > 0 && (
            <div
              role="alert"
              className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3.5 text-sm text-amber-900"
            >
              <p>
                <span className="font-semibold">Totals are incomplete:</span>{' '}
                {nutrition.mealsMissingNutrition} of {nutrition.mealsPlanned}{' '}
                planned meals are missing nutrition, so the totals and
                averages above may be lower than the real amounts. Missing:
              </p>
              <ul className="mt-2.5 list-disc space-y-2 pl-5">
                {nutrition.missingMeals.map((m, i) => (
                  <li key={`${m.title}-${m.dayName}-${m.slot}-${i}`}>
                    {m.title} ({m.dayName} {m.slot}) — missing{' '}
                    {m.missingFields.join(', ')}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-sm text-ink-soft">
            Seven-day total: {Math.round(nutrition.total.calories)} kcal ·{' '}
            {Math.round(nutrition.total.protein)} g protein ·{' '}
            {Math.round(nutrition.total.carbs)} g carbs ·{' '}
            {Math.round(nutrition.total.fat)} g fat
            {nutrition.mealsMissingNutrition > 0 && (
              <span className="font-semibold text-amber-800">
                {' '}
                (incomplete — missing values count as zero)
              </span>
            )}
          </p>

          {/* Fallback mirrors both chart sections (title + h-64 chart
              in a p-5 card) so the daily breakdown below does not
              jump when the lazy charts land. */}
          <Suspense
            fallback={
              <>
                {[0, 1].map((i) => (
                  <section
                    key={i}
                    aria-hidden="true"
                    className="rounded-2xl border border-line bg-card p-5 shadow-soft"
                  >
                    <Skeleton className="h-7 w-56 max-w-full" />
                    <Skeleton className="mt-3 h-64 w-full" />
                  </section>
                ))}
              </>
            }
          >
            <NutritionCharts chartData={chartData ?? []} />
          </Suspense>

          <section className="rounded-2xl border border-line bg-card p-5 shadow-soft">
            <h2 className="font-serif text-lg font-semibold text-ink">Daily breakdown</h2>
            <div className="mt-4 overflow-x-auto pb-1">
              <table className="w-full min-w-[520px] text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase text-ink-mute">
                    <th className="py-3 pr-3 font-semibold">Day</th>
                    <th className="py-3 pr-3 font-semibold">Calories (kcal)</th>
                    <th className="py-3 pr-3 font-semibold">Protein (g)</th>
                    <th className="py-3 pr-3 font-semibold">Carbs (g)</th>
                    <th className="py-3 pr-3 font-semibold">Fat (g)</th>
                  </tr>
                </thead>
                <tbody>
                  {rangeDays.map((d) => (
                    <tr key={d.iso} className="border-t border-line">
                      <td className="py-3 pr-3 font-medium text-ink">
                        {d.dayName}{' '}
                        <span className="text-ink-mute">
                          {d.date.toLocaleDateString(undefined, {
                            month: 'short',
                            day: 'numeric',
                            timeZone: 'UTC',
                          })}
                        </span>
                        {d.missingMeals.length > 0 && (
                          <span className="block text-xs font-normal text-amber-800">
                            Incomplete — {d.missingMeals.length}{' '}
                            {d.missingMeals.length === 1 ? 'meal' : 'meals'}{' '}
                            missing nutrition
                          </span>
                        )}
                      </td>
                      {d.mealsPlanned === 0 ? (
                        <td colSpan={4} className="py-3 pr-3 text-ink-mute">
                          Not planned
                        </td>
                      ) : (
                        <>
                          <td className="py-3 pr-3 text-ink-soft">{Math.round(d.nutrition.calories)} kcal</td>
                          <td className="py-3 pr-3 text-ink-soft">{Math.round(d.nutrition.protein)} g</td>
                          <td className="py-3 pr-3 text-ink-soft">{Math.round(d.nutrition.carbs)} g</td>
                          <td className="py-3 pr-3 text-ink-soft">{Math.round(d.nutrition.fat)} g</td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      <section
        aria-labelledby="cooked-nutrition-heading"
        className="rounded-2xl border border-line bg-card p-5 shadow-soft"
      >
        <h2 id="cooked-nutrition-heading" className="font-serif text-lg font-semibold text-ink">
          Cooked in these 7 days
        </h2>
        <p className="mt-1 text-sm text-ink-soft">
          Planned totals above are what the plan intends. This is what you
          marked as cooked, from your cooking history — the two will
          differ whenever plans change.
        </p>
        {cooked.mealsCooked === 0 ? (
          <p className="mt-3 text-sm text-ink-soft">
            Nothing marked cooked in these 7 days yet. Use “Mark as
            cooked” on a recipe and it will count here.
          </p>
        ) : (
          <>
            <p className="mt-3 text-sm text-ink">
              {cooked.mealsCooked} {cooked.mealsCooked === 1 ? 'meal' : 'meals'} cooked ·{' '}
              {cooked.servingsCooked} servings · {Math.round(cooked.total.calories)} kcal ·{' '}
              {Math.round(cooked.total.protein)} g protein ·{' '}
              {Math.round(cooked.total.carbs)} g carbs ·{' '}
              {Math.round(cooked.total.fat)} g fat
            </p>
            {cooked.mealsMissingNutrition > 0 && (
              <p className="mt-1 text-sm text-amber-800">
                Incomplete: {cooked.mealsMissingNutrition} of {cooked.mealsCooked}{' '}
                cooked meals have no saved nutrition (recorded before
                nutrition was saved with history, or the recipe had none),
                so these totals may be lower than the real amounts.
              </p>
            )}
            <ul className="mt-3.5 space-y-2 text-sm text-ink-soft">
              {cooked.entries.map((e, i) => (
                <li key={`${e.recipeId}-${e.cookedAt}-${i}`}>
                  {e.recipeTitle} — {e.cookedAt.slice(0, 10)}
                  {e.servingsCooked ? ` · ${e.servingsCooked} servings` : ''}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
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
