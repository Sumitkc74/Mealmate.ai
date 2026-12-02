import { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useMealPlans } from '@/hooks/useMealPlans';
import { useWeeklyNutrition } from '@/hooks/useNutrition';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { computeGuestWeeklyNutrition } from '@/lib/guestPlan';
import { Skeleton } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { Link } from 'react-router-dom';
import { formatWeekRange } from '@/lib/week';
import { MedicalDisclaimerBanner } from '@/components/ui/MedicalDisclaimerBanner';
import { usePageMetadata } from '@/hooks/usePageMetadata';

export function NutritionPage() {
  usePageMetadata({
    title: 'Nutrition & Macronutrient Analytics | MealMate',
    description:
      'Analyze weekly calorie, protein, carbohydrate, and fat breakdowns calculated directly from your scheduled meal plans with MealMate nutrition analytics.',
  });

  const isAuthed = useAuthStore((s) => Boolean(s.user));
  const { data: serverPlans, isLoading: loadingPlans } = useMealPlans(isAuthed);
  // Guests read their local plans and compute nutrition in the browser from
  // the stored per-recipe values (no AI estimate, no API call).
  const guestPlans = useGuestStore((s) => s.mealPlans);
  const plans = isAuthed ? serverPlans : guestPlans;
  const [planId, setPlanId] = useState<string>('');

  // Default to the most recent plan when plans first load.
  useEffect(() => {
    if (!planId && plans && plans.length > 0 && plans[0]) setPlanId(plans[0].id);
  }, [plans, planId]);

  const { data: serverNutrition, isLoading: serverLoadingNutrition } = useWeeklyNutrition(
    isAuthed ? planId || undefined : undefined
  );
  const selectedPlan = plans?.find((p) => p.id === planId);
  const guestNutrition = useMemo(
    () => (!isAuthed && selectedPlan ? computeGuestWeeklyNutrition(selectedPlan) : null),
    [isAuthed, selectedPlan]
  );
  const nutrition = isAuthed ? serverNutrition : guestNutrition;
  const loadingNutrition = isAuthed ? serverLoadingNutrition : false;

  const chartData = nutrition?.days.map((d) => ({
    day: d.day.slice(0, 3),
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
          value={planId}
          onChange={(e) => setPlanId(e.target.value)}
          className="h-11 rounded-full border border-line-strong bg-card px-3 text-sm font-medium text-ink focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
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

      {!isAuthed && (
        <div className="rounded-xl border border-line bg-card px-4 py-3 text-sm text-ink-soft">
          Guest view — these numbers come from the nutrition saved on your
          recipes, computed in this browser. Sign in for AI nutrition
          estimates.
        </div>
      )}

      {loadingNutrition || !nutrition ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <SummaryCard label="Calories / day" value={nutrition.average.calories} unit="kcal" />
            <SummaryCard label="Protein / day" value={nutrition.average.protein} unit="g" />
            <SummaryCard label="Carbs / day" value={nutrition.average.carbs} unit="g" />
            <SummaryCard label="Fat / day" value={nutrition.average.fat} unit="g" />
          </div>
          <p className="text-sm text-ink-soft">
            Week total: {Math.round(nutrition.total.calories)} kcal ·{' '}
            {Math.round(nutrition.total.protein)} g protein ·{' '}
            {Math.round(nutrition.total.carbs)} g carbs ·{' '}
            {Math.round(nutrition.total.fat)} g fat
          </p>

          <section className="rounded-2xl border border-line bg-card p-5 shadow-soft">
            <h2 className="font-serif text-lg font-semibold text-ink">Calories per day</h2>
            <div className="mt-3 h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e5dfd3" />
                  <XAxis dataKey="day" tick={{ fontSize: 12 }} />
                  <YAxis tick={{ fontSize: 12 }} />
                  <Tooltip />
                  <Bar dataKey="Calories" fill="#a85638" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="rounded-2xl border border-line bg-card p-5 shadow-soft">
            <h2 className="font-serif text-lg font-semibold text-ink">Macros per day (g)</h2>
            <div className="mt-3 h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e5dfd3" />
                  <XAxis dataKey="day" tick={{ fontSize: 12 }} />
                  <YAxis tick={{ fontSize: 12 }} />
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="Protein" stackId="m" fill="#5f7752" />
                  <Bar dataKey="Carbs" stackId="m" fill="#cc8662" />
                  <Bar dataKey="Fat" stackId="m" fill="#6e3520" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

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
                  {nutrition.days.map((d) => (
                    <tr key={d.day} className="border-t border-line">
                      <td className="py-2 font-medium text-ink">{d.day}</td>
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
