import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore, newGuestId } from '@/stores/guestStore';
import {
  aggregateGuestGrocery,
  findGuestRecipeAllergyConflict,
  mergeRegeneratedGroceryItems,
} from '@/lib/guestPlan';
import { api } from '@/lib/api';
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { AnimatePresence, motion } from 'framer-motion';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { RecipeDrawer } from '@/components/planner/RecipeDrawer';
import { MealSlot } from '@/components/planner/MealSlot';
import { RecipePickerModal } from '@/components/planner/RecipePickerModal';
import { AllergyConfirmDialog } from '@/components/planner/AllergyConfirmDialog';
import { type AllergyConflict } from '@/lib/allergens';
import { SustainabilityPanel } from '@/components/planner/SustainabilityPanel';
import { ExportPlanPdfButton } from '@/components/planner/ExportPlanPdfButton';
import {
  useMealPlans,
  useMealPlan,
  useCreateMealPlan,
  useAssignSlot,
  useGenerateGrocery,
} from '@/hooks/useMealPlans';
import {
  useGenerateWeekPlan,
  usePlanSustainability,
  type MealPlanResponse,
  type PlannedMealFootprintInput,
  type PlannerObjective,
} from '@/hooks/useAiPlanner';
import { useAiStatus } from '@/hooks/useAiStatus';
import { useMealPlanRealtime } from '@/hooks/useMealPlanRealtime';
import {
  DAYS_OF_WEEK,
  addDays,
  formatWeekRange,
  startOfWeekMondayUTC,
  toIsoDate,
} from '@/lib/week';
import { extractErrorMessage } from '@/lib/api';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import type { DayName, Recipe, Slot, MealPlan } from '@/types';

const SLOTS: Slot[] = ['breakfast', 'lunch', 'dinner'];
// Stable empty reference: returning a fresh `[]` from a zustand selector
// on every call would look like a changed value and re-render in a loop.
const NO_ALLERGIES: string[] = [];
const OBJECTIVES: { value: PlannerObjective; label: string; hint: string }[] = [
  { value: 'balanced', label: 'Balanced', hint: 'a bit of everything' },
  { value: 'eco', label: 'Lower impact', hint: 'prefer lower-footprint meals' },
  { value: 'budget', label: 'Lower cost', hint: 'keep groceries down' },
  { value: 'pantry', label: 'Use pantry first', hint: 'use what you have' },
];

function recipeFromSlot(value: unknown): Recipe | null {
  if (!value || typeof value === 'string') return null;

  const recipe = value as Recipe & { _id?: string };
  if (!recipe.id && recipe._id) {
    return { ...recipe, id: String(recipe._id) };
  }

  return recipe;
}

export function PlannerPage() {
  usePageMetadata({
    title: 'Weekly Meal Planner | MealMate',
    description:
      'Schedule your weekly breakfast, lunch, and dinner plans with automatic pantry ingredient matching and balanced daily macronutrient targets on MealMate.',
  });

  const navigate = useNavigate();
  const isAuthed = useAuthStore((s) => Boolean(s.user));
  const userAllergies = useAuthStore((s) => s.user?.allergies ?? NO_ALLERGIES);
  const [weekStart, setWeekStart] = useState<Date>(() => startOfWeekMondayUTC());
  const [picker, setPicker] = useState<{ day: DayName; slot: Slot } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Pending manual add held behind the allergy warn-and-confirm dialog.
  const [allergyConfirm, setAllergyConfirm] = useState<{
    day: DayName;
    slot: Slot;
    recipeId: string;
    conflict: AllergyConflict;
  } | null>(null);

  // Guests work against the local guest store; signed-in users use the API.
  const guestPlans = useGuestStore((s) => s.mealPlans);
  const guestPantry = useGuestStore((s) => s.pantry);
  const guestAllergies = useGuestStore((s) => s.allergies);
  const guestCreatePlan = useGuestStore((s) => s.createMealPlan);
  const guestAssignSlot = useGuestStore((s) => s.assignSlot);
  const guestGroceryLists = useGuestStore((s) => s.groceryLists);
  const guestUpsertGroceryList = useGuestStore((s) => s.upsertGroceryList);

  const {
    data: serverPlans,
    isLoading: loadingPlans,
    isError: plansIsError,
    error: plansError,
    refetch: refetchPlans,
    isFetching: plansFetching,
  } = useMealPlans(isAuthed);
  const plans = isAuthed ? serverPlans : guestPlans;
  const weekIso = toIsoDate(weekStart);

  const planForWeek = useMemo<MealPlan | undefined>(() => {
    if (!plans) return undefined;
    return plans.find((p) => toIsoDate(new Date(p.weekStartDate)) === weekIso);
  }, [plans, weekIso]);

  // For guests the plan in the store already holds full recipe objects, so
  // it is the plan. For signed-in users the detail query populates them.
  const {
    data: serverPlan,
    isLoading: loadingPlan,
    isError: planIsError,
    error: planError,
    refetch: refetchPlan,
    isFetching: planFetching,
  } = useMealPlan(isAuthed ? planForWeek?.id : undefined);
  const plan = isAuthed ? serverPlan : planForWeek;
  const createPlan = useCreateMealPlan();
  const assignSlot = useAssignSlot();
  const genGrocery = useGenerateGrocery();
  const genWeek = useGenerateWeekPlan();
  const aiStatus = useAiStatus();
  const llmAvailable = aiStatus.llmOnline;
  const serviceOnline = aiStatus.serviceOnline;
  const [aiNote, setAiNote] = useState<string | null>(null);
  const [useLlm, setUseLlm] = useState(false);
  const [objective, setObjective] = useState<PlannerObjective>('balanced');
  const [lastAiResponse, setLastAiResponse] = useState<MealPlanResponse | null>(null);

  // Subscribe to live updates for this plan so other browser tabs / devices
  // refresh automatically when slots change.
  useMealPlanRealtime(planForWeek?.id);

  async function ensurePlan(): Promise<MealPlan> {
    if (plan) return plan;
    if (planForWeek) return planForWeek;
    if (!isAuthed) return guestCreatePlan(weekIso);
    return createPlan.mutateAsync({ weekStartDate: weekIso });
  }

  /** Resolve a picked/dragged recipe id to its full object for guest slots. */
  async function resolveGuestRecipe(recipeId: string): Promise<Recipe | null> {
    const guest = useGuestStore.getState().recipes.find((r) => r.id === recipeId);
    if (guest) return guest;
    try {
      const { data } = await api.get<{ recipe: Recipe }>(`/recipes/${recipeId}`);
      return data.recipe;
    } catch {
      return null;
    }
  }

  /**
   * Manual add-to-plan choke point — every manual entry funnels through
   * here (recipe picker, drag-and-drop from the drawer). Anyone with
   * saved allergies — signed-in users from their profile, guests from
   * the pantry page's allergy input (guest store) — gets a
   * warn-and-confirm when the picked recipe contains a conflicting
   * ingredient; cancelling leaves the slot untouched.
   */
  async function handleAssign(day: DayName, slot: Slot, recipeId: string | null) {
    setError(null);
    if (recipeId) {
      const allergies = isAuthed ? userAllergies : guestAllergies;
      if (allergies.length > 0) {
        const recipe = await resolveGuestRecipe(recipeId);
        if (recipe) {
          const conflict = findGuestRecipeAllergyConflict(recipe, allergies);
          if (conflict) {
            setAllergyConfirm({ day, slot, recipeId, conflict });
            return;
          }
        }
        // Unresolvable recipe: fall through and assign (fail-open) rather
        // than blocking the user over a lookup failure.
      }
    }
    await performAssign(day, slot, recipeId);
  }

  /** The actual slot write, used by handleAssign and by the dialog's confirm. */
  async function performAssign(day: DayName, slot: Slot, recipeId: string | null) {
    try {
      if (!isAuthed) {
        const target = await ensurePlan();
        const recipe = recipeId ? await resolveGuestRecipe(recipeId) : null;
        if (recipeId && !recipe) {
          setError('Could not find that recipe.');
          return;
        }
        guestAssignSlot(target.id, day, slot, recipe);
        return;
      }
      const target = await ensurePlan();
      await assignSlot.mutateAsync({ planId: target.id, day, slot, recipeId });
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not update slot'));
    }
  }

  /** Dialog confirm: the user accepted the warning, so add it anyway. */
  async function confirmAllergyAssign() {
    if (!allergyConfirm) return;
    const { day, slot, recipeId } = allergyConfirm;
    setAllergyConfirm(null);
    await performAssign(day, slot, recipeId);
  }

  async function handleGenerateGrocery() {
    if (!plan) return;
    setError(null);
    try {
      if (!isAuthed) {
        // Local-only: aggregate the plan's ingredients minus the guest
        // pantry. Regenerating updates the plan's existing list (checked
        // and manual items carry over) instead of duplicating it.
        const fresh = aggregateGuestGrocery(plan, guestPantry);
        const previousItems = guestGroceryLists
          .filter((l) => l.mealPlan === plan.id)
          .flatMap((l) => l.items);
        const items = mergeRegeneratedGroceryItems(fresh, previousItems);
        const listId = guestUpsertGroceryList({
          id: newGuestId(),
          user: 'guest',
          mealPlan: plan.id,
          items,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
        navigate(`/grocery/${listId}`);
        return;
      }
      const list = await genGrocery.mutateAsync({ mealPlanId: plan.id, usePantry: true });
      navigate(`/grocery/${list.id}`);
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not generate grocery list'));
    }
  }

  /**
   * Build a full week from the AI service. Recipes that aren't seeded into
   * Mongo (no `_id`) are skipped — the user can drag those in manually.
   */
  async function handleAiGenerate() {
    if (!isAuthed) {
      navigate('/login', {
        state: { from: '/planner', message: 'Sign in to generate your week with AI.' },
      });
      return;
    }
    setError(null);
    setAiNote(null);
    try {
      const target = await ensurePlan();
      const ai = await genWeek.mutateAsync({
        useLlm: useLlm && llmAvailable,
        objective,
      });
      setLastAiResponse(ai);
      let assigned = 0;
      let skipped = 0;
      for (const d of ai.days) {
        for (const m of d.meals) {
          if (!m._id) {
            skipped += 1;
            continue;
          }
          // AI service sends lowercase day names; DayName is capitalized.
          const rawDay = d.day.trim().toLowerCase();
          const day = (rawDay.charAt(0).toUpperCase() +
            rawDay.slice(1)) as DayName;
          const slot = m.slot.toLowerCase() as Slot;
          if (!DAYS_OF_WEEK.includes(day) || !SLOTS.includes(slot)) continue;
          await assignSlot.mutateAsync({ planId: target.id, day, slot, recipeId: m._id });
          assigned += 1;
        }
      }
      const strategyLabel = ai.strategy === 'llm' ? 'AI' : 'MealMate';
      setAiNote(
        skipped > 0
          ? `${strategyLabel} filled ${assigned} meals. ${skipped} slots stayed empty — no matching recipe in the library.`
          : `${strategyLabel} filled ${assigned} meals based on your pantry and preferences.`
      );
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not generate week plan'));
    }
  }

  const dayMap: Record<DayName, MealPlan['days'][number] | undefined> = useMemo(() => {
    const map = {} as Record<DayName, MealPlan['days'][number] | undefined>;
    if (plan) for (const d of plan.days) map[d.day] = d;
    return map;
  }, [plan]);

  /**
   * The plan to export as PDF. Prefer the saved plan (it holds every
   * manually assigned meal, not just AI-generated ones); fall back to the
   * last AI response (e.g. for guests, who have no saved plan). Export was
   * previously wired only to the AI response, so it stayed disabled after
   * a manual assignment.
   */
  const planToExport = useMemo<MealPlanResponse | null>(() => {
    if (plan) {
      const days = plan.days
        .map((d) => ({
          day: d.day,
          meals: SLOTS.flatMap((slot) => {
            const r = recipeFromSlot(d[slot]);
            if (!r) return [];
            return [{ slot, recipe_id: r.id, title: r.title, tags: r.tags ?? [] }];
          }),
        }))
        .filter((d) => d.meals.length > 0);
      if (days.length > 0) {
        return { success: true, strategy: 'heuristic', days };
      }
    }
    return lastAiResponse;
  }, [plan, lastAiResponse]);

  const filledCount = plan
    ? plan.days.reduce(
        (count, day) =>
          count + SLOTS.filter((slot) => recipeFromSlot(day[slot])).length,
        0
      )
    : 0;
  const planProgress = Math.round((filledCount / 21) * 100);

  // Sustainability follows the current plan (saved/manual/generated/guest),
  // not just the last Generate response, so it survives reloads.
  const plannedMeals = useMemo<PlannedMealFootprintInput[]>(() => {
    if (!plan) return [];
    return DAYS_OF_WEEK.flatMap((day) => {
      const dayDoc = dayMap[day];
      if (!dayDoc) return [];
      return SLOTS.flatMap((slot) => {
        const r = recipeFromSlot(dayDoc[slot]);
        if (!r) return [];
        return [
          {
            day,
            recipeId: r.id,
            title: r.title,
            ingredients: (r.ingredients ?? []).map((i) => i.name).filter(Boolean),
          },
        ];
      });
    });
  }, [plan, dayMap]);
  const sustainability = usePlanSustainability(plannedMeals);

  return (
    <DndProvider backend={HTML5Backend}>
      <div className="space-y-6">

        <header className="border-b border-line pb-5">
          <h1 className="mt-2 font-serif text-3xl font-semibold text-ink">
            Plan your week
          </h1>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-ink-soft">
            Tap <span className="font-semibold text-ink">+ Add</span> in any
            meal slot, drag recipes on desktop, or let MealMate draft the week.
          </p>
        </header>

        {!isAuthed && (
          <div className="rounded-xl border border-line bg-card px-4 py-3 text-sm text-ink-soft">
            You&apos;re trying MealMate as a guest — plans you build here are
            saved in this browser only, and move to your account when you{' '}
            <Link to="/login" className="font-medium text-brand-700 hover:underline">
              sign in
            </Link>
            . AI week generation still needs an account.
          </div>
        )}

        {isAuthed && (plansIsError || planIsError) && (
          <div
            role="alert"
            className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
          >
            {extractErrorMessage(
              planIsError ? planError : plansError,
              'Could not load your meal plan.'
            )}{' '}
            The calendar below may be incomplete — this is a loading
            error, not an empty week.{' '}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              loading={plansFetching || planFetching}
              onClick={() => {
                void refetchPlans();
                if (planForWeek?.id) void refetchPlan();
              }}
            >
              Retry
            </Button>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-brand-300 bg-brand-50 px-4 py-3 text-sm text-brand-900"
          >
            {error}
          </div>
        )}

        <AnimatePresence>
          {aiNote && (
            <motion.div
              key={aiNote}
              role="status"
              initial={{ opacity: 0, y: -6, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.98 }}
              transition={{ duration: 0.22 }}
              className="rounded-xl border border-line bg-card px-4 py-3 text-sm text-ink"
            >
              {aiNote}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Two columns from the same top: controls + calendar on the left
            (same width), recipe sidebar on the right. */}
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr),260px] lg:items-stretch">
          <div className="min-w-0 space-y-4">
        <section
          aria-label="Week progress and actions"
          className="rounded-2xl border border-line bg-card p-4 shadow-soft"
        >
          <div className="flex min-w-0 flex-col gap-4">
            <div className="w-full min-w-0">
              <div>
                <p className="text-sm font-semibold text-ink">
                  {filledCount} of 21 meals planned
                </p>
                <p className="mt-0.5 text-xs text-ink-mute">
                  {filledCount === 0
                    ? 'Add one meal to start your grocery list.'
                    : filledCount === 21
                      ? 'Your week is complete.'
                      : 'Keep filling slots, or shop for what you have planned.'}
                </p>
              </div>
              <div
                className="mt-2 h-2 overflow-hidden rounded-full bg-canvas-soft"
                role="progressbar"
                aria-label="Meals planned"
                aria-valuemin={0}
                aria-valuemax={21}
                aria-valuenow={filledCount}
              >
                <div
                  className="h-full rounded-full bg-brand-600 transition-all"
                  style={{ width: `${planProgress}%` }}
                />
              </div>
            </div>

            <div className="flex w-full min-w-0 flex-wrap items-stretch gap-3">
              <div
                role="group"
                aria-label="Fill my week"
                className="min-w-0 rounded-xl border border-line bg-canvas p-3"
              >
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-mute">
                  Fill my week
                </p>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <label
                    htmlFor="planner-priority"
                    className="text-sm font-medium text-ink"
                  >
                    Priority
                  </label>
                  <select
                    id="planner-priority"
                    value={objective}
                    onChange={(e) => setObjective(e.target.value as PlannerObjective)}
                    className="h-11 w-full min-w-0 max-w-full rounded-full border border-line-strong bg-card px-3 text-base font-medium text-ink focus:border-brand-500 sm:text-sm focus:outline-none focus:ring-2 focus:ring-brand-200 sm:w-auto"
                    title="What to prioritize when filling your week"
                  >
                    {OBJECTIVES.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}: {o.hint}
                      </option>
                    ))}
                  </select>
                  {llmAvailable && serviceOnline && (
                    <label
                      className="flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border border-line bg-card px-3 text-sm font-medium text-ink transition hover:bg-canvas-soft"
                      title="On: AI picks the meals. Off: MealMate picks them for you."
                    >
                      <input
          name="use-ai-planner"
                        type="checkbox"
                        checked={useLlm}
                        onChange={(e) => setUseLlm(e.target.checked)}
                        className="h-4 w-4 accent-brand-600"
                      />
                      AI picks the meals
                    </label>
                  )}
                  {serviceOnline || !isAuthed ? (
                    <Button
                      variant="secondary"
                      onClick={handleAiGenerate}
                      loading={genWeek.isPending || assignSlot.isPending}
                      disabled={createPlan.isPending}
                      title="Fill the week using your pantry, preferences and allergies"
                      className="max-w-full whitespace-nowrap"
                    >
                      Generate my week
                    </Button>
                  ) : aiStatus.loading ? (
                    <p className="rounded-full border border-line bg-canvas-soft px-3 py-2 text-xs text-ink-soft">
                      Waking up the AI service…
                    </p>
                  ) : (
                    <p className="rounded-full border border-brand-200 bg-brand-50 px-3 py-2 text-xs text-brand-900">
                      AI planner offline — add meals manually.
                    </p>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>

          <div className="min-w-0 rounded-2xl border border-line bg-card p-4 shadow-soft">
            {/* The week date sits on top of the calendar, next to the week
                navigation — its heading lines up with the recipe library
                heading in the drawer beside it. */}
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-mute">
                Week of {formatWeekRange(weekStart)}
              </h2>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label="Previous week"
                  onClick={() => setWeekStart((w) => addDays(w, -7))}
                >
                  ←
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setWeekStart(startOfWeekMondayUTC())}
                >
                  Today
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label="Next week"
                  onClick={() => setWeekStart((w) => addDays(w, 7))}
                >
                  →
                </Button>
              </div>
            </div>
            {loadingPlans || loadingPlan ? (
              <div className="grid grid-cols-[64px_repeat(7,minmax(0,1fr))] gap-1.5 lg:grid-cols-[56px_repeat(7,minmax(0,1fr))]">
                {Array.from({ length: 8 * 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-16 w-full" />
                ))}
              </div>
            ) : (
              <>
                {/* Mobile keeps the horizontal scroll; on desktop all
                    7 days fit the card width (fluid columns, no fixed
                    minimum), so there is no scrollbar. */}
                <div className="overflow-x-auto lg:overflow-visible">
                  <div className="grid min-w-[760px] grid-cols-[88px_repeat(7,minmax(110px,1fr))] gap-2 lg:min-w-0 lg:grid-cols-[56px_repeat(7,minmax(0,1fr))] lg:gap-1.5">
                    <div />
                    {DAYS_OF_WEEK.map((d, i) => {
                      const date = addDays(weekStart, i);
                      return (
                        <div key={d} className="min-w-0 text-center">
                          <p className="truncate text-xs font-semibold uppercase tracking-wide text-ink-mute">
                            {d.slice(0, 3)}
                          </p>
                          <p className="truncate text-xs text-ink-mute">
                            {date.toLocaleDateString(undefined, {
                              month: 'short',
                              day: 'numeric',
                              timeZone: 'UTC',
                            })}
                          </p>
                        </div>
                      );
                    })}

                    {SLOTS.map((slot) => (
                      <FragmentRow key={slot}>
                        <div className="flex items-center text-xs font-semibold uppercase tracking-wide text-ink-mute lg:text-[10px] lg:tracking-normal">
                          {slot}
                        </div>
                        {DAYS_OF_WEEK.map((day) => {
                          const dayDoc = dayMap[day];
                          const r = recipeFromSlot(dayDoc?.[slot]);
                          return (
                            <MealSlot
                              key={`${day}-${slot}`}
                              day={day}
                              slot={slot}
                              recipe={r}
                              onAssign={(recipeId) => handleAssign(day, slot, recipeId)}
                              onClear={() => handleAssign(day, slot, null)}
                              onPickRequest={() => setPicker({ day, slot })}
                              disabled={assignSlot.isPending || createPlan.isPending}
                            />
                          );
                        })}
                      </FragmentRow>
                    ))}
                  </div>
                </div>

              </>
            )}

            {plan && plan.days.some((d) => (d.snacks ?? []).length > 0) && (
              <div className="mt-4 rounded-xl border border-line bg-canvas px-3 py-2 text-sm text-ink-soft">
                <p className="font-semibold text-ink">Also planned (extras)</p>
                <ul className="mt-1 space-y-1">
                  {plan.days.flatMap((d) =>
                    (d.snacks ?? []).map((snack, i) => {
                      const r = recipeFromSlot(snack);
                      return (
                        <li key={`${d.day}-${i}`}>
                          {d.day}:{' '}
                          {r ? (
                            <Link to={`/recipes/${r.id}`} className="font-medium text-brand-700 hover:underline">
                              {r.title}
                            </Link>
                          ) : (
                            'extra recipe'
                          )}
                        </li>
                      );
                    })
                  )}
                </ul>
              </div>
            )}

            <div
              role="group"
              aria-label="Use this plan"
              className="mt-4 flex min-w-0 flex-wrap items-center justify-between gap-2"
            >
              <p className="text-xs font-semibold uppercase tracking-wide text-ink-mute">
                Use this plan
              </p>
              <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
                <Button
                  size="sm"
                  onClick={handleGenerateGrocery}
                  loading={genGrocery.isPending}
                  disabled={!plan || filledCount === 0}
                  title={
                    filledCount === 0
                      ? 'Add at least one meal first'
                      : 'Create a grocery list from this plan'
                  }
                  className="max-w-full whitespace-nowrap"
                >
                  Generate grocery list
                </Button>
                <ExportPlanPdfButton
                  plan={planToExport}
                  weekLabel={formatWeekRange(weekStart)}
                  disabled={!planToExport}
                  size="sm"
                />
              </div>
            </div>
          </div>
          </div>

          <div className="relative hidden min-w-0 lg:block">
            <RecipeDrawer />
          </div>
        </div>

        {/* Full width below planner + sidebar: the stat cards were
            cramped and clipping in the narrow sidebar. Always shown —
            empty state until meals are planned. */}
        <SustainabilityPanel
          summary={sustainability.data?.summary}
          days={sustainability.data?.days}
          mealsPlanned={filledCount}
          isLoading={sustainability.isLoading}
        />

        <RecipePickerModal
          open={Boolean(picker)}
          title={picker ? `Pick a recipe for ${picker.day} · ${picker.slot}` : ''}
          onClose={() => setPicker(null)}
          onPick={async (id) => {
            if (!picker) return;
            const target = picker;
            setPicker(null);
            await handleAssign(target.day, target.slot, id);
          }}
        />

        {allergyConfirm && (
          <AllergyConfirmDialog
            conflict={allergyConfirm.conflict}
            onConfirm={confirmAllergyAssign}
            onCancel={() => setAllergyConfirm(null)}
          />
        )}
      </div>
    </DndProvider>
  );
}

// Fragments inside grid layout (so each row of slots still flows column-wise).
function FragmentRow({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
