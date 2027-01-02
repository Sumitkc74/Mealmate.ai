import { useEffect, useMemo, useState } from 'react';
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
import { DismissibleHint } from '@/components/ui/DismissibleHint';
import { UndoToast, useUndoToast } from '@/components/ui/UndoToast';
import { Skeleton } from '@/components/ui/Skeleton';
import { RecipeDrawer } from '@/components/planner/RecipeDrawer';
import { MealSlot } from '@/components/planner/MealSlot';
import { DateRangePicker } from '@/components/planner/DateRangePicker';
import { RecipePickerModal } from '@/components/planner/RecipePickerModal';
import { AllergyConfirmDialog } from '@/components/planner/AllergyConfirmDialog';
import { SnackConfirmDialog } from '@/components/planner/SnackConfirmDialog';
import { looksLikeFullMeal } from '@/lib/snackWarning';
import { type AllergyConflict } from '@/lib/allergens';
import { SustainabilityPanel } from '@/components/planner/SustainabilityPanel';
import { ExportPlanPdfButton } from '@/components/planner/ExportPlanPdfButton';
import {
  useMealPlans,
  useMealPlan,
  useCreateMealPlan,
  useUpdatePlanDays,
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
  todayIsoLocal,
} from '@/lib/week';
import { extractErrorMessage } from '@/lib/api';
import { useUpdateProfile } from '@/hooks/useProfile';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import type { DayName, Recipe, Slot, MealPlan, MealPlanDay } from '@/types';
import {
  MAX_ITEMS_PER_SLOT,
  MEAL_SLOTS,
  addItemToDays,
  effectivePortions,
  normalizeMealPlan,
  pruneDayPortions,
  removeItemFromDays,
  setPortionsInDays,
  slotItemId,
  slotItems,
  slotRecipes,
} from '@/lib/mealPlanSlots';
import { copyDayIntoDays, excludeMealsFromDay, lockKey, toggleLock } from '@/lib/plannerCopyLock';
import {
  buildWeekTemplate,
  loadWeekTemplate,
  saveWeekTemplate,
  templateDayAsMealPlanDay,
  templateMealCount,
  type WeekTemplate,
} from '@/lib/plannerTemplate';

const SLOTS: Slot[] = MEAL_SLOTS;
// Stable empty reference: returning a fresh `[]` from a zustand selector
// on every call would look like a changed value and re-render in a loop.
const NO_ALLERGIES: string[] = [];
const OBJECTIVES: { value: PlannerObjective; label: string; hint: string }[] = [
  { value: 'balanced', label: 'Balanced', hint: 'a bit of everything' },
  { value: 'eco', label: 'Lower impact', hint: 'prefer meals with lower climate impact' },
  { value: 'budget', label: 'Lower cost', hint: 'keep groceries down' },
  { value: 'pantry', label: 'Use pantry first', hint: 'use what you have' },
];


export function PlannerPage() {
  usePageMetadata({
    title: 'Meal Planner | MealMate',
    description:
      'Plan breakfast, lunch, dinner and snacks for the next 7 days, then make a grocery list from your plan.',
  });

  const navigate = useNavigate();
  const isAuthed = useAuthStore((s) => Boolean(s.user));
  const userId = useAuthStore((s) => s.user?.id);
  // Weekly template saved in this browser (scoped to this account).
  const [weekTemplate, setWeekTemplate] = useState<WeekTemplate | null>(null);
  const [templateSavePrompt, setTemplateSavePrompt] = useState(false);
  const [templateBusy, setTemplateBusy] = useState(false);
  useEffect(() => {
    setWeekTemplate(loadWeekTemplate(userId));
  }, [userId]);
  const userAllergies = useAuthStore((s) => s.user?.allergies ?? NO_ALLERGIES);
  const [weekStart, setWeekStart] = useState<Date>(() => new Date(`${todayIsoLocal()}T00:00:00Z`));
  const [picker, setPicker] = useState<{ day: DayName; slot: Slot; dateIso: string } | null>(null);
  // Phones show one day at a time (daily view); wider screens show
  // the whole week. Null = today when it is in the displayed range.
  const [mobileDayIso, setMobileDayIso] = useState<string | null>(null);
  const undo = useUndoToast();
  const [error, setError] = useState<string | null>(null);
  // Pending manual add held behind the allergy warn-and-confirm dialog.
  const [allergyConfirm, setAllergyConfirm] = useState<{
    day: DayName;
    dateIso: string;
    slot: Slot;
    recipeId: string;
    conflict: AllergyConflict;
  } | null>(null);
  const [aiExistingPrompt, setAiExistingPrompt] = useState(false);
  // Boxes locked against AI fill/replace (local only, date+slot keys).
  const [lockedSlots, setLockedSlots] = useState<ReadonlySet<string>>(new Set());
  const [clearPrompt, setClearPrompt] = useState(false);
  const [snackConfirm, setSnackConfirm] = useState<{
    day: DayName;
    dateIso: string;
    slot: Slot;
    recipeId: string;
    title: string;
  } | null>(null);

  // Guests work against the local guest store; signed-in users use the API.
  const guestPlans = useGuestStore((s) => s.mealPlans);
  const guestPantry = useGuestStore((s) => s.pantry);
  const guestHouseholdSize = useGuestStore((s) => s.householdSize);
  const guestSetHouseholdSize = useGuestStore((s) => s.setHouseholdSize);
  const profileHouseholdSize = useAuthStore((s) => s.user?.householdSize);
  const householdSize = isAuthed ? profileHouseholdSize : guestHouseholdSize;
  const updateProfile = useUpdateProfile();
  async function handleHouseholdSize(value: string) {
    const size = value === '' ? undefined : Number(value);
    if (!isAuthed) {
      guestSetHouseholdSize(size);
      return;
    }
    try {
      await updateProfile.mutateAsync({ householdSize: size ?? null });
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not save household size. Please try again.'));
    }
  }
  const guestAllergies = useGuestStore((s) => s.allergies);
  const guestCreatePlan = useGuestStore((s) => s.createMealPlan);
  const guestAssignSlot = useGuestStore((s) => s.assignSlot);
  const guestRemoveSlotItem = useGuestStore((s) => s.removeSlotItem);
  const guestSetSlotPortions = useGuestStore((s) => s.setSlotPortions);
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
  // Past days are view-only: nothing can be added before today.
  const todayIso = todayIsoLocal();
  // Rolling 7 days from the displayed start (today by default, e.g.
  // Tuesday to next Monday), reading across Monday-week plans.
  const displayDates = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const dayNameFor = (date: Date): DayName => DAYS_OF_WEEK[(date.getUTCDay() + 6) % 7]!;
  const mondayIsoFor = (dateIso: string) => {
    const d = new Date(`${dateIso}T00:00:00Z`);
    return toIsoDate(addDays(d, -((d.getUTCDay() + 6) % 7)));
  };
  const planForDate = (dateIso: string) =>
    plans?.find((p) => toIsoDate(new Date(p.weekStartDate)) === mondayIsoFor(dateIso));
  const dayDocForDate = (dateIso: string) => {
    const p = planForDate(dateIso);
    if (!p) return undefined;
    const day = dayNameFor(new Date(`${dateIso}T00:00:00Z`));
    return normalizeMealPlan(p).days.find((d) => d.day === day);
  };

  const planForWeek = useMemo<MealPlan | undefined>(() => {
    if (!plans) return undefined;
    return plans.find(
      (p) => toIsoDate(new Date(p.weekStartDate)) === mondayIsoFor(weekIso)
    );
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

  // The displayed rolling 7 days, resolved across stored Monday-week
  // plans. Grocery, PDF, clear and the progress counts all read this,
  // not just the first week's plan. Signed-in detail plan wins for
  // its week (it carries tags/ingredients the list populate omits).
  const displayedDays = displayDates.map((date) => {
    const dateIso = toIsoDate(date);
    const owner = planForDate(dateIso);
    const day = dayNameFor(date);
    const source = owner && plan && plan.id === owner.id ? plan : owner;
    const dayDoc = source
      ? normalizeMealPlan(source).days.find((d) => d.day === day)
      : undefined;
    return { date, dateIso, day, plan: owner, dayDoc };
  });
  const displayedFilledCount = displayedDays.reduce(
    (count, { dayDoc }) =>
      count + SLOTS.reduce((n, slot) => n + slotItems(dayDoc?.[slot]).length, 0),
    0
  );
  const effectiveMobileDayIso =
    mobileDayIso && displayedDays.some((d) => d.dateIso === mobileDayIso)
      ? mobileDayIso
      : displayedDays.some((d) => d.dateIso === todayIso)
        ? todayIso
        : displayedDays[0]?.dateIso;
  const displayedFilledBoxes = displayedDays.reduce(
    (count, { dayDoc }) =>
      count + SLOTS.filter((slot) => slotItems(dayDoc?.[slot]).length > 0).length,
    0
  );
  const createPlan = useCreateMealPlan();
  const updatePlanDays = useUpdatePlanDays();
  const genGrocery = useGenerateGrocery();
  const genWeek = useGenerateWeekPlan();
  const aiStatus = useAiStatus();
  const llmAvailable = aiStatus.llmOnline;
  const serviceOnline = aiStatus.serviceOnline;
  const [aiNote, setAiNote] = useState<string | null>(null);
  // Snacks and drinks are opt-in: AI fill adds them only if asked.
  const [includeSnacks, setIncludeSnacks] = useState(false);
  const [includeDrinks, setIncludeDrinks] = useState(false);
  // AI fill duration: any span up to one week. Default is the full
  // displayed week (Monday to Sunday); pick a start and end date.
  const [aiStart, setAiStart] = useState(() => toIsoDate(startOfWeekMondayUTC()));
  const [aiEnd, setAiEnd] = useState(() =>
    toIsoDate(addDays(startOfWeekMondayUTC(), 6))
  );
  useEffect(() => {
    const start = toIsoDate(weekStart) < todayIso ? todayIso : toIsoDate(weekStart);
    setAiStart(start);
    setAiEnd(toIsoDate(addDays(new Date(`${start}T00:00:00Z`), 6)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weekStart]);
  const aiDurationDays = Math.round(
    (Date.parse(`${aiEnd}T00:00:00Z`) - Date.parse(`${aiStart}T00:00:00Z`)) /
      86_400_000
  ) + 1;
  const aiDurationValid = aiDurationDays >= 1 && aiDurationDays <= 7;
  const [objective, setObjective] = useState<PlannerObjective>('balanced');
  const [lastAiResponse, setLastAiResponse] = useState<MealPlanResponse | null>(null);
  // AI picks are previewed before anything is saved: the user can
  // drop or replace single meals, then apply or discard the rest.
  const [aiPreview, setAiPreview] = useState<{
    ai: MealPlanResponse;
    replaceExisting: boolean;
    excluded: ReadonlySet<string>;
  } | null>(null);
  const [previewReplacing, setPreviewReplacing] = useState<string | null>(null);
  const [previewApplying, setPreviewApplying] = useState(false);

  // Subscribe to live updates for this plan so other browser tabs / devices
  // refresh automatically when slots change.
  useMealPlanRealtime(planForWeek?.id);

  async function ensurePlan(dateIso: string = weekIso): Promise<MealPlan> {
    const existing = planForDate(dateIso);
    if (existing) {
      return isAuthed && plan && plan.id === existing.id ? plan : existing;
    }
    const monday = mondayIsoFor(dateIso);
    if (!isAuthed) return guestCreatePlan(monday);
    return createPlan.mutateAsync({ weekStartDate: monday });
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
   * Bulk copy/template source with saved-allergy conflicts removed.
   * Bulk actions are automated: conflicts are hard-excluded and
   * counted, unlike a single manual add's warn-and-confirm.
   */
  async function allergyScreenedSourceDay(
    sourceDay: MealPlanDay | undefined
  ): Promise<{ day: MealPlanDay | undefined; excluded: number }> {
    const allergies = isAuthed ? userAllergies : guestAllergies;
    if (!sourceDay || allergies.length === 0) return { day: sourceDay, excluded: 0 };
    const conflictIds = new Set<string>();
    for (const slot of SLOTS) {
      for (const item of slotItems(sourceDay[slot])) {
        const id = slotItemId(item);
        if (!id || conflictIds.has(id)) continue;
        const recipe = slotRecipes([item])[0] ?? (await resolveGuestRecipe(id));
        if (recipe && findGuestRecipeAllergyConflict(recipe, allergies)) {
          conflictIds.add(id);
        }
      }
    }
    return excludeMealsFromDay(sourceDay, conflictIds);
  }

  /** Items currently in one box of the loaded plan (empty if no plan). */
  function boxItems(day: DayName, slot: Slot, dateIso?: string) {
    const dayDoc = dateIso
      ? dayDocForDate(dateIso)
      : (plan ?? planForWeek)?.days.find((d) => d.day === day);
    return slotItems(dayDoc?.[slot]);
  }

  /**
   * Why a recipe cannot go into this box, in plain words, or null when
   * it can: the same recipe twice in one box, or a full box.
   */
  function addBlockedMessage(day: DayName, slot: Slot, recipeId: string, dateIso?: string): string | null {
    const items = boxItems(day, slot, dateIso);
    if (items.some((item) => slotItemId(item) === recipeId)) {
      return 'That recipe is already in this box.';
    }
    if (items.length >= MAX_ITEMS_PER_SLOT) {
      return `This box is full. You can add up to ${MAX_ITEMS_PER_SLOT} recipes in each box.`;
    }
    return null;
  }

  /** Open the picker for a box, unless the box is already full. */
  function handlePickRequest(day: DayName, slot: Slot, dateIso: string) {
    setError(null);
    if (boxItems(day, slot, dateIso).length >= MAX_ITEMS_PER_SLOT) {
      setError(
        `This box is full. You can add up to ${MAX_ITEMS_PER_SLOT} recipes in each box.`
      );
      return;
    }
    setPicker({ day, slot, dateIso });
  }

  /**
   * Manual add-to-plan choke point — every manual entry funnels through
   * here (recipe picker, drag-and-drop from the drawer). The recipe is
   * added to the box; recipes already there stay. Anyone with saved
   * allergies — signed-in users from their profile, guests from the
   * pantry page's allergy input (guest store) — gets a warn-and-confirm
   * when the picked recipe contains a conflicting ingredient;
   * cancelling leaves the box untouched.
   */
  async function handleAssign(day: DayName, slot: Slot, recipeId: string, dateIso: string = weekIso) {
    if (dateIso < todayIso) {
      setError('Past days are view-only. You cannot add meals before today.');
      return;
    }
    setError(null);
    const blocked = addBlockedMessage(day, slot, recipeId, dateIso);
    if (blocked) {
      setError(blocked);
      return;
    }
    const allergies = isAuthed ? userAllergies : guestAllergies;
    const recipe =
      allergies.length > 0 || slot === 'snacks'
        ? await resolveGuestRecipe(recipeId)
        : null;
    if (slot === 'snacks' && looksLikeFullMeal(recipe)) {
      setSnackConfirm({ day, dateIso, slot, recipeId, title: recipe?.title ?? 'This recipe' });
      return;
    }
    if (allergies.length > 0 && recipe) {
      const conflict = findGuestRecipeAllergyConflict(recipe, allergies);
      if (conflict) {
        setAllergyConfirm({ day, dateIso, slot, recipeId, conflict });
        return;
      }
    }
    // Unresolvable recipe: fall through and add (fail-open) rather
    // than blocking the user over a lookup failure.
    await performAssign(day, slot, recipeId, dateIso);
  }

  /** Snack dialog confirm: add it, with the allergy check still applied. */
  async function confirmSnackAssign() {
    if (!snackConfirm) return;
    const { day, dateIso, slot, recipeId } = snackConfirm;
    setSnackConfirm(null);
    const allergies = isAuthed ? userAllergies : guestAllergies;
    if (allergies.length > 0) {
      const recipe = await resolveGuestRecipe(recipeId);
      if (recipe) {
        const conflict = findGuestRecipeAllergyConflict(recipe, allergies);
        if (conflict) {
          setAllergyConfirm({ day, dateIso, slot, recipeId, conflict });
          return;
        }
      }
    }
    await performAssign(day, slot, recipeId, dateIso);
  }

  /** Save updated days for a signed-in user (full week, id arrays). */
  async function saveDays(target: MealPlan, days: MealPlanDay[]) {
    await updatePlanDays.mutateAsync({
      planId: target.id,
      days,
      version: typeof target.version === 'number' ? target.version : undefined,
    });
  }

  /** The actual add, used by handleAssign and by the dialog's confirm. */
  async function performAssign(day: DayName, slot: Slot, recipeId: string, dateIso: string = weekIso) {
    try {
      const target = await ensurePlan(dateIso);
      if (!isAuthed) {
        const recipe = await resolveGuestRecipe(recipeId);
        if (!recipe) {
          setError('Could not find that recipe.');
          return;
        }
        guestAssignSlot(target.id, day, slot, recipe);
        return;
      }
      const days = addItemToDays(target.days, day, slot, recipeId);
      if (!days) {
        setError(addBlockedMessage(day, slot, recipeId, dateIso) ?? 'Could not add that recipe.');
        return;
      }
      await saveDays(target, days);
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not update that meal. Please try again.'));
    }
  }

  /** Take one recipe out of a box; the rest of the box stays. */
  async function handleRemove(day: DayName, slot: Slot, recipeId: string, dateIso: string = weekIso) {
    if (dateIso < todayIso) return;
    setError(null);
    const removed = boxItems(day, slot, dateIso).find(
      (item) => slotItemId(item) === recipeId
    );
    const title =
      removed && typeof removed !== 'string' ? removed.title : 'Recipe';
    try {
      const target = await ensurePlan(dateIso);
      if (!isAuthed) {
        guestRemoveSlotItem(target.id, day, slot, recipeId);
      } else {
        await saveDays(target, removeItemFromDays(target.days, day, slot, recipeId));
      }
      undo.showUndo(`Removed ${title} from ${day} ${slot}`, () => {
        void performAssign(day, slot, recipeId, dateIso);
      });
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not update that meal. Please try again.'));
    }
  }

  /** Set servings to cook for one planned recipe (stepper in the box). */
  async function handlePortions(
    day: DayName,
    slot: Slot,
    recipeId: string,
    portions: number,
    dateIso: string = weekIso
  ) {
    if (dateIso < todayIso) return;
    setError(null);
    try {
      const target = await ensurePlan(dateIso);
      if (!isAuthed) {
        guestSetSlotPortions(target.id, day, slot, recipeId, portions);
        return;
      }
      await saveDays(target, setPortionsInDays(target.days, day, slot, recipeId, portions));
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not update servings. Please try again.'));
    }
  }

  /** Clear every box in the displayed 7 days (past days stay). */
  async function handleClearWeek() {
    setClearPrompt(false);
    setError(null);
    try {
      // Group displayed dates by stored plan and send ONE update per
      // plan: per-day updates reuse the same cached version, so the
      // second day 409s after the first already saved.
      const byPlan = new Map<string, { target: MealPlan; daysToClear: Set<DayName> }>();
      for (const { dateIso, day, plan: target } of displayedDays) {
        if (dateIso < todayIso || !target) continue;
        let bucket = byPlan.get(target.id);
        if (!bucket) {
          bucket = { target, daysToClear: new Set() };
          byPlan.set(target.id, bucket);
        }
        bucket.daysToClear.add(day);
      }
      for (const { target, daysToClear } of byPlan.values()) {
        if (!isAuthed) {
          for (const day of daysToClear) {
            for (const slot of SLOTS) guestAssignSlot(target.id, day, slot, null);
          }
        } else {
          const days = normalizeMealPlan(target).days.map((d) =>
            daysToClear.has(d.day)
              ? pruneDayPortions({
                  ...d,
                  breakfast: [],
                  lunch: [],
                  dinner: [],
                  snacks: [],
                  drinks: [],
                })
              : d
          );
          await saveDays(target, days);
        }
      }
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not clear these 7 days. Please try again.'));
    }
  }

  /**
   * Copy one displayed day's meals to another displayed day (same
   * boxes, adding only what is missing). The target day is never a
   * past day; copying from a past day only reads it. One update for
   * the target day's stored plan, grouped like handleClearWeek.
   */
  async function handleCopyDay(sourceDateIso: string, targetDateIso: string) {
    if (targetDateIso < todayIso || targetDateIso === sourceDateIso) return;
    const sourceDay = dayDocForDate(sourceDateIso);
    const targetDay = dayNameFor(new Date(`${targetDateIso}T00:00:00Z`));
    setError(null);
    try {
      const target = await ensurePlan(targetDateIso);
      const screened = await allergyScreenedSourceDay(sourceDay);
      // Group by stored plan (one target day = one bucket) so the
      // versioned save happens once, like clear-week.
      const byPlan = new Map<string, { target: MealPlan; days: MealPlanDay[]; copied: number }>();
      const result = copyDayIntoDays(screened.day, normalizeMealPlan(target).days, targetDay);
      byPlan.set(target.id, { target, days: result.days, copied: result.copied });
      if (result.copied === 0) {
        setError(
          screened.excluded > 0
            ? 'Nothing copied — the meals on that day conflict with your saved allergies, or are already on the target day.'
            : 'Nothing copied — those meals are already on that day, or its boxes are full.'
        );
        return;
      }
      for (const bucket of byPlan.values()) {
        if (!isAuthed) {
          const beforeDay = normalizeMealPlan(bucket.target).days.find(
            (d) => d.day === targetDay
          );
          for (const slot of SLOTS) {
            const already = new Set(
              slotItems(beforeDay?.[slot]).map((i) => slotItemId(i))
            );
            for (const item of slotItems(sourceDay?.[slot])) {
              const recipe =
                slotRecipes([item])[0] ??
                (await resolveGuestRecipe(slotItemId(item) ?? ''));
              if (!recipe) continue;
              guestAssignSlot(bucket.target.id, targetDay, slot, recipe);
              // Servings to cook copy with newly copied meals only.
              const id = slotItemId(item);
              const portions = id ? screened.day?.portions?.[slot]?.[id] : undefined;
              if (id && portions !== undefined && !already.has(id)) {
                guestSetSlotPortions(bucket.target.id, targetDay, slot, id, portions);
              }
            }
          }
        } else {
          await saveDays(bucket.target, bucket.days);
        }
      }
      setAiNote(
        `Copied ${result.copied} ${result.copied === 1 ? 'meal' : 'meals'} to ${targetDay}. Meals already there stayed.` +
          (screened.excluded > 0
            ? ` ${screened.excluded} ${screened.excluded === 1 ? 'meal was' : 'meals were'} left out because of your saved allergies.`
            : '')
      );
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not copy that day. Please try again.'));
    }
  }

  /** Save the displayed 7 days as this browser's weekly template. */
  function handleSaveTemplate() {
    setTemplateSavePrompt(false);
    setError(null);
    const template = buildWeekTemplate(displayedDays);
    if (templateMealCount(template) === 0) {
      setError('Add at least one meal first, then save the template.');
      return;
    }
    if (!saveWeekTemplate(userId, template)) {
      setError('This browser could not save the template. Storage may be full or blocked.');
      return;
    }
    setWeekTemplate(template);
    const savedCount = templateMealCount(template);
    setAiNote(
      `Template saved in this browser (${savedCount} ${savedCount === 1 ? 'meal' : 'meals'}). Applying it adds missing meals on the same weekdays.`
    );
  }

  /**
   * Apply the saved template to the displayed 7 days, weekday by
   * weekday, adding only what is missing. Past days are untouched.
   * Displayed days are grouped by their stored plan and each plan gets
   * ONE update, like clear-week and copy-day, so versioned saves do
   * not collide.
   */
  async function handleApplyTemplate() {
    if (!weekTemplate || templateBusy) return;
    setError(null);
    setTemplateBusy(true);
    try {
      const byPlan = new Map<
        string,
        { target: MealPlan; days: MealPlanDay[]; added: number }
      >();
      let added = 0;
      let skipped = 0;
      let pastSkipped = 0;
      let allergyExcluded = 0;
      for (const { dateIso, day } of displayedDays) {
        const sourceDay = templateDayAsMealPlanDay(weekTemplate, day);
        const wanted = SLOTS.reduce((n, slot) => n + slotItems(sourceDay[slot]).length, 0);
        if (wanted === 0) continue;
        if (dateIso < todayIso) {
          pastSkipped += wanted;
          continue;
        }
        const target = await ensurePlan(dateIso);
        let bucket = byPlan.get(target.id);
        if (!bucket) {
          bucket = { target, days: normalizeMealPlan(target).days, added: 0 };
          byPlan.set(target.id, bucket);
        }
        const screened = await allergyScreenedSourceDay(sourceDay);
        allergyExcluded += screened.excluded;
        const result = copyDayIntoDays(screened.day, bucket.days, day);
        bucket.days = result.days;
        bucket.added += result.copied;
        added += result.copied;
        skipped += result.skipped;
      }
      if (added === 0) {
        setError(
          pastSkipped > 0 && skipped === 0
            ? 'Nothing applied — the template meals for these days are all in the past. Past days stay as they are.'
            : 'Nothing applied — those meals are already in this week, or their boxes are full.'
        );
        return;
      }
      let unresolved = 0;
      for (const bucket of byPlan.values()) {
        if (bucket.added === 0) continue;
        if (!isAuthed) {
          // Guests store full recipes; resolve each template id and
          // add only the ones the merge actually placed.
          const before = normalizeMealPlan(bucket.target).days;
          for (const dayDoc of bucket.days) {
            for (const slot of SLOTS) {
              const already = new Set(
                slotItems(before.find((d) => d.day === dayDoc.day)?.[slot]).map((i) =>
                  slotItemId(i)
                )
              );
              for (const item of slotItems(dayDoc[slot])) {
                const id = slotItemId(item);
                if (!id || already.has(id)) continue;
                const recipe = await resolveGuestRecipe(id);
                if (recipe) {
                  guestAssignSlot(bucket.target.id, dayDoc.day, slot, recipe);
                  const portions = dayDoc.portions?.[slot]?.[id];
                  if (portions !== undefined) {
                    guestSetSlotPortions(bucket.target.id, dayDoc.day, slot, id, portions);
                  }
                } else unresolved += 1;
              }
            }
          }
        } else {
          await saveDays(bucket.target, bucket.days);
        }
      }
      const placed = added - unresolved;
      const notes: string[] = [];
      if (unresolved > 0) notes.push(`${unresolved} could not be found anymore`);
      if (skipped > 0) notes.push(`${skipped} skipped (already there or box full)`);
      if (pastSkipped > 0) notes.push('past days were left alone');
      if (allergyExcluded > 0)
        notes.push(
          `${allergyExcluded} left out because of your saved allergies`
        );
      setAiNote(
        `Template applied: added ${placed} ${placed === 1 ? 'meal' : 'meals'}, and meals already there stayed.` +
          (notes.length > 0 ? ` Note: ${notes.join('; ')}.` : '')
      );
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not apply the template. Please try again.'));
    } finally {
      setTemplateBusy(false);
    }
  }

  /** Dialog confirm: the user accepted the warning, so add it anyway. */
  async function confirmAllergyAssign() {
    if (!allergyConfirm) return;
    const { day, slot, recipeId } = allergyConfirm;
    setAllergyConfirm(null);
    await performAssign(day, slot, recipeId, allergyConfirm.dateIso);
  }

  async function handleGenerateGrocery() {
    const withPlan = displayedDays.filter(
      (d): d is typeof d & { plan: MealPlan } => Boolean(d.plan)
    );
    if (withPlan.length === 0 || displayedFilledCount === 0) return;
    setError(null);
    try {
      if (!isAuthed) {
        // Local-only: aggregate the displayed days (across stored
        // weeks) minus the guest pantry. Regenerating updates the
        // first plan's existing list (checked and manual items carry
        // over) instead of duplicating it.
        const firstPlan = withPlan[0]!.plan;
        const synthetic: MealPlan = {
          id: firstPlan.id,
          user: 'guest',
          weekStartDate: weekIso,
          days: displayedDays.map(
            ({ day, dayDoc }) =>
              dayDoc ?? {
                day,
                breakfast: [],
                lunch: [],
                dinner: [],
                drinks: [],
                snacks: [],
              }
          ),
        };
        const fresh = aggregateGuestGrocery(synthetic, guestPantry, householdSize);
        const previousItems = guestGroceryLists
          .filter((l) => l.mealPlan === firstPlan.id)
          .flatMap((l) => l.items);
        const items = mergeRegeneratedGroceryItems(fresh, previousItems);
        const listId = guestUpsertGroceryList({
          id: newGuestId(),
          user: 'guest',
          mealPlan: firstPlan.id,
          items,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
        navigate(`/grocery/${listId}`);
        return;
      }
      const list = await genGrocery.mutateAsync({
        mealPlanIds: [...new Set(withPlan.map((d) => d.plan.id))],
        dates: withPlan.map((d) => d.dateIso),
        usePantry: true,
      });
      navigate(`/grocery/${list.id}`);
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not make the grocery list. Please try again.'));
    }
  }

  /**
   * Build the chosen days from the AI service. Recipes that aren't seeded into
   * Mongo (no `_id`) are skipped — the user can drag those in manually.
   */
  function existingInAiRange(): number {
    let count = 0;
    for (let i = 0; i < aiDurationDays; i += 1) {
      const date = addDays(new Date(`${aiStart}T00:00:00Z`), i);
      const iso = toIsoDate(date);
      const dayName = DAYS_OF_WEEK[(date.getUTCDay() + 6) % 7]!;
      for (const p of plans ?? []) {
        const monday = toIsoDate(new Date(p.weekStartDate));
        const offset = Math.round(
          (Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${monday}T00:00:00Z`)) / 86_400_000
        );
        if (offset < 0 || offset > 6) continue;
        const dayDoc = normalizeMealPlan(p).days.find((d) => d.day === dayName);
        if (dayDoc) {
          count += SLOTS.reduce(
            (n, slot) =>
              lockedSlots.has(lockKey(iso, slot))
                ? n
                : n + slotItems(dayDoc[slot]).length,
            0
          );
        }
      }
    }
    return count;
  }

  async function handleAiGenerate() {
    if (!isAuthed) {
      navigate('/login', {
        state: { from: '/planner', message: 'Sign in to generate a plan with AI.' },
      });
      return;
    }
    if (!aiDurationValid) {
      setError('Pick an end date within 7 days of the start date.');
      return;
    }
    if (existingInAiRange() > 0) {
      setAiExistingPrompt(true);
      return;
    }
    await runAiGenerate(false);
  }

  async function runAiGenerate(replaceExisting: boolean) {
    setAiExistingPrompt(false);
    setError(null);
    setAiNote(null);
    try {
      const ai = await genWeek.mutateAsync({
        useLlm: llmAvailable,
        objective,
        includeSnacks,
        includeDrinks,
        durationDays: aiDurationDays,
        startDate: aiStart,
      });
      setLastAiResponse(ai);
      // Preview first: nothing is saved until the user applies.
      setAiPreview({ ai, replaceExisting, excluded: new Set() });
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not fill your plan with AI. Please try again.'));
    }
  }

  /** Replace one previewed meal with a similar library recipe. */
  async function replacePreviewMeal(dayIndex: number, mealIndex: number) {
    if (!aiPreview) return;
    const key = `${dayIndex}:${mealIndex}`;
    const current = aiPreview.ai.days[dayIndex]?.meals[mealIndex];
    if (!current) return;
    setPreviewReplacing(key);
    setError(null);
    try {
      const inPreview = new Set(
        aiPreview.ai.days.flatMap((d) => d.meals.map((m) => m._id).filter(Boolean))
      );
      type Candidate = { _id?: string; recipe_id: string; title: string; tags?: string[] };
      let candidates: Candidate[] = [];
      try {
        const { data } = await api.post<{ results: Candidate[] }>(
          `/ai/recipes/${encodeURIComponent(current.recipe_id)}/similar`,
          { top_k: 10, strategy: 'hybrid' }
        );
        candidates = data.results ?? [];
      } catch {
        candidates = [];
      }
      if (!candidates.some((c) => c._id && !inPreview.has(c._id))) {
        // Not in the AI dataset / no similar picks: fall back to
        // pantry-matched library suggestions (allergy/diet screened
        // server-side either way).
        const { data } = await api.post<{ results: Candidate[] }>(
          '/ai/recipes/recommend',
          { scope: 'database', top_k: 20, usePantry: true }
        );
        candidates = [...candidates, ...(data.results ?? [])];
      }
      const pick = candidates.find((c) => c._id && !inPreview.has(c._id));
      if (!pick?._id) {
        setError('No other recipe could be suggested for that meal. You can remove it instead.');
        return;
      }
      setAiPreview((prev) => {
        if (!prev) return prev;
        const days = prev.ai.days.map((d, di) =>
          di !== dayIndex
            ? d
            : {
                ...d,
                meals: d.meals.map((m, mi) =>
                  mi !== mealIndex
                    ? m
                    : {
                        ...m,
                        _id: pick._id,
                        recipe_id: pick.recipe_id,
                        title: pick.title,
                        tags: pick.tags ?? m.tags,
                      }
                ),
              }
        );
        return { ...prev, ai: { ...prev.ai, days } };
      });
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not suggest another recipe. Please try again.'));
    } finally {
      setPreviewReplacing(null);
    }
  }

  async function applyAiPreview() {
    if (!aiPreview) return;
    const { ai, replaceExisting, excluded } = aiPreview;
    setPreviewApplying(true);
    setError(null);
    try {
      let assigned = 0;
      let skipped = 0;
      // Group generated days by their week's plan (a span of up to 7
      // days can cross into the next week). Recipes already in a box
      // stay; duplicates and full boxes are skipped.
      const byWeek = new Map<string, { plan: MealPlan; days: MealPlanDay[] }>();
      const startDate = new Date(`${aiStart}T00:00:00Z`);
      for (const [index, d] of ai.days.entries()) {
        const date = d.date
          ? new Date(`${d.date}T00:00:00Z`)
          : addDays(startDate, index);
        const monday = startOfWeekMondayUTC(
          new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
        );
        const mondayIso = toIsoDate(monday);
        let bucket = byWeek.get(mondayIso);
        if (!bucket) {
          let target =
            mondayIso === weekIso
              ? (plan ?? planForWeek)
              : plans?.find((p) => toIsoDate(new Date(p.weekStartDate)) === mondayIso);
          if (!target) {
            target = await createPlan.mutateAsync({ weekStartDate: mondayIso });
          }
          bucket = { plan: target, days: normalizeMealPlan(target).days };
          byWeek.set(mondayIso, bucket);
        }
        const day = DAYS_OF_WEEK[(date.getUTCDay() + 6) % 7]!;
        const replacedSlots = new Set<string>();
        for (const [mealIndex, m] of d.meals.entries()) {
          if (excluded.has(`${index}:${mealIndex}`)) continue;
          if (!m._id) {
            skipped += 1;
            continue;
          }
          const rawSlot = m.slot.toLowerCase();
          // Drinks live in a meal box; snacks/drinks only when opted in.
          const isDrink =
            rawSlot === 'drink' || rawSlot === 'drinks' ||
            (m.tags ?? []).some((t) => t.toLowerCase() === 'drink');
          const isSnack =
            rawSlot === 'snack' || rawSlot === 'snacks' ||
            (m.tags ?? []).some((t) => ['snack', 'snacks'].includes(t.toLowerCase()));
          if ((isDrink && !includeDrinks) || (isSnack && !includeSnacks)) continue;
          // AI snacks must be light: drop full-meal picks, never warn.
          if (isSnack && looksLikeFullMeal({ tags: m.tags ?? [] })) continue;
          const slot = (isDrink ? 'dinner' : isSnack ? 'snacks' : rawSlot) as Slot;
          if (!SLOTS.includes(slot)) continue;
          // Locked box: AI neither clears nor adds to it.
          if (lockedSlots.has(lockKey(toIsoDate(date), slot))) continue;
          // Today: do not fill a meal whose time has already passed.
          if (toIsoDate(date) === todayIso) {
            const cutoff: Record<string, number> = {
              breakfast: 11,
              lunch: 15,
              snacks: 18,
              dinner: 22,
            };
            if (new Date().getHours() >= (cutoff[slot] ?? 24)) continue;
          }
          // Replace only slots the generator actually fills: passed
          // meals today and opted-out snacks/drinks keep existing.
          if (replaceExisting && !replacedSlots.has(slot)) {
            bucket.days = bucket.days.map((dd) =>
              dd.day === day ? pruneDayPortions({ ...dd, [slot]: [] }) : dd
            );
            replacedSlots.add(slot);
          }
          const next = addItemToDays(bucket.days, day, slot, m._id);
          if (!next) {
            skipped += 1;
            continue;
          }
          bucket.days = next;
          assigned += 1;
        }
      }
      if (assigned > 0) {
        for (const bucket of byWeek.values()) {
          await saveDays(bucket.plan, bucket.days);
        }
      }
      const strategyLabel = ai.strategy === 'llm' ? 'AI' : 'MealMate';
      // Honest why note: the plan response carries no per-meal
      // reasons, so say what the picks were based on overall — the
      // chosen priority, pantry, preferences and allergies — rather
      // than inventing a reason for each meal.
      const chosen = OBJECTIVES.find((o) => o.value === (ai.objective ?? objective));
      const basis = chosen
        ? ` for your “${chosen.label}” priority, using your pantry, preferences and allergies`
        : ' based on your pantry and preferences';
      setAiNote(
        `${strategyLabel} filled ${assigned} ${assigned === 1 ? 'meal' : 'meals'}${basis}.` +
          (skipped > 0
            ? ` ${skipped} ${skipped === 1 ? 'pick' : 'picks'} could not be added (already there, box full, or no longer in the library).`
            : '')
      );
      setAiPreview(null);
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not fill your plan with AI. Please try again.'));
    } finally {
      setPreviewApplying(false);
    }
  }

  /**
   * The displayed rolling 7 days to export as PDF (across stored
   * weeks, every manually assigned meal); fall back to the last AI
   * response when nothing is planned yet.
   */
  const planToExport = useMemo<MealPlanResponse | null>(() => {
    const days = displayedDays
      .map(({ date, dateIso, day, dayDoc }) => ({
        day: `${day} ${date.toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          timeZone: 'UTC',
        })}`,
        date: dateIso,
        meals: SLOTS.flatMap((slot) =>
          slotRecipes(dayDoc?.[slot]).map((r) => ({
            slot,
            recipe_id: r.id,
            title: r.title,
            tags: r.tags ?? [],
          }))
        ),
      }))
      .filter((d) => d.meals.length > 0);
    if (days.length > 0) {
      return { success: true, strategy: 'heuristic', days };
    }
    return lastAiResponse;
    // displayedDays is rebuilt each render from plans/weekStart.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plans, plan, weekStart, lastAiResponse]);

  // Every recipe in every box counts; the bar tracks how many of the
  // week's boxes (7 days × 4) have at least one recipe.
  const filledCount = displayedFilledCount;
  const filledBoxes = displayedFilledBoxes;
  const totalBoxes = DAYS_OF_WEEK.length * SLOTS.length;
  const planProgress = Math.round((filledBoxes / totalBoxes) * 100);

  // Sustainability follows the current plan (saved/manual/generated/guest),
  // not just the last Generate response, so it survives reloads.
  const plannedMeals = useMemo<PlannedMealFootprintInput[]>(
    () =>
      displayedDays.flatMap(({ day, dayDoc }) =>
        dayDoc
          ? SLOTS.flatMap((slot) =>
              slotRecipes(dayDoc[slot]).map((r) => ({
                day,
                recipeId: r.id,
                title: r.title,
                // Actual amounts as written for the full recipe, plus
                // servings/portions so the footprint scales the same
                // way grocery amounts do (portions/servings).
                ingredients: (r.ingredients ?? [])
                  .filter((i) => i.name)
                  .map((i) => ({
                    name: i.name,
                    ...(typeof i.quantity === 'number' && i.quantity > 0
                      ? { quantity: i.quantity }
                      : {}),
                    ...(i.unit ? { unit: i.unit } : {}),
                  })),
                servings: r.servings > 0 ? r.servings : 1,
                portions: effectivePortions(dayDoc, slot, r, householdSize),
              }))
            )
          : []
      ),
    // displayedDays is rebuilt each render from plans/weekStart.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [plans, plan, weekStart, householdSize]
  );
  const sustainability = usePlanSustainability(plannedMeals);

  return (
    <DndProvider backend={HTML5Backend}>
      <div className="space-y-6">
        <UndoToast toast={undo.toast} onDismiss={undo.dismiss} />

        <header className="border-b border-line pb-5">
          <h1 className="mt-2 font-serif text-3xl font-semibold text-ink">
            Plan your week
          </h1>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-ink-soft">
            Tap <span className="font-semibold text-ink">+ Add</span> in any
            box to add recipes. Servings you set change grocery amounts and
            nutrition totals.
          </p>
        </header>

        <DismissibleHint hintKey="planner-first-time">
          Start with one meal — you do not need to fill every box. When you
          are ready, make your grocery list from the meals you picked.
        </DismissibleHint>

        {!isAuthed && (
          <div className="rounded-xl border border-line bg-card px-4 py-3.5 text-sm text-ink-soft">
            You&apos;re trying MealMate as a guest — plans you build here are
            saved in this browser only, and move to your account when you{' '}
            <Link to="/login" className="font-medium text-brand-700 hover:underline">
              sign in
            </Link>
            . Fill with AI needs an account.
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
            The plan below may be incomplete. This is a loading problem,
            not an empty plan.{' '}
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

        {aiPreview && (
          <section
            aria-label="Preview AI picks"
            className="rounded-2xl border border-brand-300 bg-card p-4 sm:p-5 shadow-soft"
          >
            <h2 className="text-base font-semibold text-ink">Check these picks first</h2>
            <p className="mt-1 text-sm text-ink-soft">
              Nothing is saved yet. Remove any meal you do not want, or replace
              one meal with a similar recipe, then add the rest to your plan.
            </p>
            <div className="mt-3 space-y-3">
              {aiPreview.ai.days.map((d, dayIndex) => (
                <div key={`${d.day}-${dayIndex}`}>
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-mute">
                    {d.day}
                    {d.date ? ` · ${d.date}` : ''}
                  </h3>
                  <ul className="mt-2 space-y-2.5">
                    {d.meals.map((m, mealIndex) => {
                      const key = `${dayIndex}:${mealIndex}`;
                      const excluded = aiPreview.excluded.has(key);
                      return (
                        <li
                          key={key}
                          className={`flex flex-wrap items-center gap-3 rounded-lg border border-line px-3.5 py-3 text-sm ${excluded ? 'opacity-50' : ''}`}
                        >
                          <span className="w-20 shrink-0 capitalize text-ink-mute">{m.slot}</span>
                          {m._id ? (
                            <Link
                              to={`/recipes/${m._id}`}
                              className={`min-w-0 flex-1 font-medium text-ink hover:text-brand-700 ${excluded ? 'line-through' : ''}`}
                            >
                              {m.title}
                            </Link>
                          ) : (
                            <span className="min-w-0 flex-1 font-medium text-ink">{m.title}</span>
                          )}
                          <button
                            type="button"
                            disabled={excluded || previewReplacing === key || previewApplying}
                            onClick={() => void replacePreviewMeal(dayIndex, mealIndex)}
                            className="rounded border border-line bg-card px-3 py-1.5 text-xs font-semibold text-text hover:bg-canvas transition disabled:opacity-50"
                          >
                            {previewReplacing === key ? 'Finding…' : 'Replace'}
                          </button>
                          <button
                            type="button"
                            disabled={previewApplying}
                            onClick={() =>
                              setAiPreview((prev) => {
                                if (!prev) return prev;
                                const next = new Set(prev.excluded);
                                if (next.has(key)) next.delete(key);
                                else next.add(key);
                                return { ...prev, excluded: next };
                              })
                            }
                            className="rounded border border-line bg-card px-3 py-1.5 text-xs font-semibold text-text hover:bg-canvas transition disabled:opacity-50"
                          >
                            {excluded ? 'Keep' : 'Remove'}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
            <div className="mt-4 flex flex-wrap justify-end gap-3">
              <Button
                variant="secondary"
                size="sm"
                disabled={previewApplying}
                onClick={() => setAiPreview(null)}
              >
                Discard
              </Button>
              <Button
                size="sm"
                loading={previewApplying}
                onClick={() => void applyAiPreview()}
              >
                Add these meals
              </Button>
            </div>
          </section>
        )}

        <section
          aria-label="Week progress and actions"
          className="rounded-2xl border border-line bg-card p-4 sm:p-5 shadow-soft"
        >
          <div className="flex min-w-0 flex-col gap-4">
            <div className="w-full min-w-0">
              <div>
                <p className="text-sm font-semibold text-ink">
                  {filledCount} {filledCount === 1 ? 'meal' : 'meals'} planned
                </p>
                <p className="mt-0.5 text-xs text-ink-mute">
                  {filledCount === 0
                    ? 'Add one meal to start your grocery list.'
                    : filledBoxes === totalBoxes
                      ? 'Every box has something in it.'
                      : 'Keep filling boxes, or shop for what you have planned.'}
                </p>
              </div>
              <div
                className="mt-2 h-2 overflow-hidden rounded-full bg-canvas-soft"
                role="progressbar"
                aria-label="Meals planned"
                aria-valuemin={0}
                aria-valuemax={totalBoxes}
                aria-valuenow={filledBoxes}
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
                aria-label="Fill with AI"
                className="w-full min-w-0 flex-1 rounded-xl border border-line bg-canvas p-4"
              >
                <p className="mb-2.5 text-xs font-semibold uppercase tracking-wide text-ink-mute">
                  Fill with AI
                </p>
                <p className="mb-3.5 text-xs leading-relaxed text-ink-mute">
                  {isAuthed
                    ? 'Pick up to 7 days. You will see the picks first and can change or remove any meal before adding them. Locked boxes stay as they are.'
                    : 'Pick up to 7 days after you sign in. You will see the picks first and can change or remove any meal before adding them.'}
                </p>
                <div className="flex min-w-0 flex-wrap items-center gap-3">
                  <DateRangePicker
                    start={aiStart}
                    end={aiEnd}
                    onChange={(nextStart, nextEnd) => {
                      setAiStart(nextStart);
                      setAiEnd(nextEnd);
                    }}
                  />
                  <span className="text-sm text-ink-mute" aria-live="polite">
                    {aiDurationValid
                      ? `${aiDurationDays} ${aiDurationDays === 1 ? 'day' : 'days'}`
                      : 'Up to 7 days'}
                  </span>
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
                    className="h-11 min-w-[140px] flex-1 sm:flex-none sm:w-[132px] max-w-full rounded-full border border-line-strong bg-card px-3 text-base font-medium text-ink focus:border-brand-500 sm:text-sm focus:outline-none focus:ring-2 focus:ring-brand-200"
                    title={OBJECTIVES.find((o) => o.value === objective)?.hint}
                  >
                    {OBJECTIVES.map((o) => (
                      <option key={o.value} value={o.value} title={o.hint}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                  <label
                    className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-full border border-line bg-card px-4 text-sm font-medium text-ink transition hover:bg-canvas-soft"
                    title="Off: no snacks are added. You can add snacks yourself any time."
                  >
                    <input
                      name="include-snacks"
                      type="checkbox"
                      checked={includeSnacks}
                      onChange={(e) => setIncludeSnacks(e.target.checked)}
                      className="h-4 w-4 accent-brand-600"
                    />
                    Add snacks
                  </label>
                  <label
                    className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-full border border-line bg-card px-4 text-sm font-medium text-ink transition hover:bg-canvas-soft"
                    title="Off: no drinks are added. Drinks go in a breakfast, lunch or dinner box."
                  >
                    <input
                      name="include-drinks"
                      type="checkbox"
                      checked={includeDrinks}
                      onChange={(e) => setIncludeDrinks(e.target.checked)}
                      className="h-4 w-4 accent-brand-600"
                    />
                    Add drinks
                  </label>
                  {serviceOnline || !isAuthed ? (
                    <Button
                      variant="secondary"
                      onClick={handleAiGenerate}
                      loading={genWeek.isPending || updatePlanDays.isPending}
                      disabled={createPlan.isPending}
                      title="Fill the chosen days using your pantry, preferences and allergies. Locked boxes stay as they are."
                      className="max-w-full flex-1 whitespace-nowrap sm:flex-none"
                    >
                      Generate plan
                    </Button>
                  ) : aiStatus.loading ? (
                    <p className="rounded-full border border-line bg-canvas-soft px-3 py-2 text-xs text-ink-soft">
                      Waking up the AI service…
                    </p>
                  ) : (
                    <p className="rounded-full border border-brand-200 bg-brand-50 px-3 py-2 text-xs text-brand-900">
                      AI fill is not available right now. Add meals yourself with + Add.
                    </p>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Recipe sidebar sits beside the planner card at the same
            height (list scrolls inside), so dragging to Sunday stays
            on screen. */}
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr),260px] lg:items-stretch">
          <div className="min-w-0 rounded-2xl border border-line bg-card p-4 sm:p-5 shadow-soft">
            {/* The week date sits on top of the calendar, next to the week
                navigation — its heading lines up with the recipe library
                heading in the drawer beside it. */}
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-mute">
                  7 days: {formatWeekRange(weekStart)}
                </h2>
                {displayDates.some((d) => toIsoDate(d) < todayIso) && (
                  <p className="mt-0.5 text-xs text-ink-mute">
                    Past days are view-only. You cannot add meals before today.
                  </p>
                )}
                <p className="mt-0.5 text-xs text-ink-mute">
                  Save these 7 days as a template in this browser. Applying
                  it adds missing meals on the same weekdays and leaves past
                  days alone.
                </p>
                <label className="mt-3 flex flex-wrap items-center gap-2.5 text-xs text-ink-soft">
                  Cooking for
                  <select
                    aria-label="Household size, default servings to cook"
                    value={householdSize ?? ''}
                    onChange={(e) => void handleHouseholdSize(e.target.value)}
                    className="h-9 rounded-full border border-line bg-card px-2 text-sm text-ink focus:border-brand-500 focus:outline-none"
                  >
                    <option value="">Recipe servings</option>
                    {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                      <option key={n} value={n}>
                        {n} {n === 1 ? 'person' : 'people'}
                      </option>
                    ))}
                  </select>
                  <span className="text-ink-mute">
                    Default servings for meals without their own setting.
                    Grocery amounts, nutrition and sustainability follow it.
                  </span>
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setWeekStart(new Date(`${todayIso}T00:00:00Z`))}
                >
                  Today
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label="Previous 7 days"
                  onClick={() => setWeekStart((w) => addDays(w, -7))}
                >
                  ←
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label="Next 7 days"
                  onClick={() => setWeekStart((w) => addDays(w, 7))}
                >
                  →
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={filledCount === 0}
                  title={
                    filledCount === 0
                      ? 'Add at least one meal first'
                      : 'Save these 7 days as a template in this browser'
                  }
                  onClick={() =>
                    weekTemplate ? setTemplateSavePrompt(true) : handleSaveTemplate()
                  }
                >
                  Save template
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!weekTemplate || templateBusy}
                  loading={templateBusy}
                  title={
                    weekTemplate
                      ? 'Add the saved template meals to these 7 days'
                      : 'Save a template first'
                  }
                  onClick={() => void handleApplyTemplate()}
                >
                  Apply template
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setClearPrompt(true)}
                >
                  Clear
                </Button>
              </div>
            </div>
            {loadingPlans || loadingPlan ? (
              <div
                role="status"
                aria-busy="true"
                aria-label="Loading your meal plan"
                className="grid grid-cols-[64px_repeat(4,minmax(0,1fr))] gap-2.5 lg:grid-cols-[88px_repeat(4,minmax(0,1fr))]"
              >
                <span className="sr-only">Loading your meal plan…</span>
                {Array.from({ length: 5 * 8 }).map((_, i) => (
                  <Skeleton key={i} className="h-16 w-full" />
                ))}
              </div>
            ) : (
              <>
                {/* Phones: daily view — pick a day, its four meal
                    boxes show in a 2x2 grid with labels inside each
                    box. Wider screens: days as rows, meals as
                    columns, the whole week at once. */}
                <div
                  role="group"
                  aria-label="Choose a day"
                  className="mb-4 flex gap-2 overflow-x-auto pb-2 sm:hidden"
                >
                  {displayedDays.map(({ date, dateIso, day }) => (
                    <button
                      key={dateIso}
                      type="button"
                      aria-pressed={dateIso === effectiveMobileDayIso}
                      onClick={() => setMobileDayIso(dateIso)}
                      className={`min-h-[44px] shrink-0 rounded-full border px-4 text-xs font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${
                        dateIso === effectiveMobileDayIso
                          ? 'border-ink bg-ink text-canvas'
                          : 'border-line bg-card text-ink-soft'
                      }`}
                    >
                      {day.slice(0, 3)}{' '}
                      {date.toLocaleDateString(undefined, {
                        day: 'numeric',
                        timeZone: 'UTC',
                      })}
                    </button>
                  ))}
                </div>
                <div className="overflow-x-auto sm:overflow-x-auto lg:overflow-visible">
                    <div className="grid grid-cols-2 gap-3 sm:gap-2.5 sm:min-w-[640px] sm:grid-cols-[88px_repeat(4,minmax(120px,1fr))] lg:min-w-0 lg:grid-cols-[88px_repeat(4,minmax(0,1fr))] lg:gap-2">
                      <div className="hidden sm:block" />
                      {SLOTS.map((slot) => (
                        <div
                          key={slot}
                          className="hidden min-w-0 truncate text-center text-xs font-semibold uppercase tracking-wide text-ink-mute sm:block"
                        >
                          {slot}
                        </div>
                      ))}
                      {displayDates.map((date) => {
                        const day = dayNameFor(date);
                        const dateIso = toIsoDate(date);
                        const dayDoc = dayDocForDate(dateIso);
                        return (
                          <FragmentRow key={dateIso}>
                            <div
                              className={`min-w-0 flex-col justify-center gap-2 max-sm:col-span-2 ${
                                dateIso === effectiveMobileDayIso
                                  ? 'flex'
                                  : 'hidden sm:flex'
                              }`}
                            >
                              <p className="truncate text-xs font-semibold uppercase tracking-wide text-ink-mute">
                                {day.slice(0, 3)}
                              </p>
                              <p className="truncate text-xs text-ink-mute">
                                {date.toLocaleDateString(undefined, {
                                  month: 'short',
                                  day: 'numeric',
                                  timeZone: 'UTC',
                                })}
                              </p>
                              {SLOTS.some((slot) => slotItems(dayDoc?.[slot]).length > 0) && (
                                <select
                                  title="Copy these meals to another day. Meals already there stay, and servings copy too."
                                  aria-label={`Copy ${day} meals to another day`}
                                  value=""
                                  onChange={(e) => {
                                    if (e.target.value) void handleCopyDay(dateIso, e.target.value);
                                  }}
                                  className="h-7 w-full min-w-0 rounded-full border border-line bg-card px-1 text-[11px] text-ink-soft focus:border-brand-500 focus:outline-none"
                                >
                                  <option value="">Copy to…</option>
                                  {displayedDays
                                    .filter((d) => d.dateIso !== dateIso && d.dateIso >= todayIso)
                                    .map((d) => (
                                      <option key={d.dateIso} value={d.dateIso}>
                                        {d.day.slice(0, 3)}{' '}
                                        {d.date.toLocaleDateString(undefined, {
                                          month: 'short',
                                          day: 'numeric',
                                          timeZone: 'UTC',
                                        })}
                                      </option>
                                    ))}
                                </select>
                              )}
                              {dateIso >= todayIso &&
                                SLOTS.some((slot) => slotItems(dayDoc?.[slot]).length > 0) && (
                                  <div
                                    className="flex flex-wrap gap-2"
                                    role="group"
                                    aria-label={`Lock ${day} boxes for AI`}
                                  >
                                    {SLOTS.filter(
                                      (slot) => slotItems(dayDoc?.[slot]).length > 0
                                    ).map((slot) => {
                                      const locked = lockedSlots.has(lockKey(dateIso, slot));
                                      return (
                                        <button
                                          key={slot}
                                          type="button"
                                          aria-pressed={locked}
                                          aria-label={`${locked ? 'Unlock' : 'Lock'} ${day} ${slot} so AI ${locked ? 'can' : 'cannot'} change it`}
                                          title={`${locked ? 'Unlock' : 'Lock'} ${slot}: AI will ${locked ? 'be able to change' : 'not change'} this box`}
                                          onClick={() =>
                                            setLockedSlots((prev) => toggleLock(prev, dateIso, slot))
                                          }
                                          className={`rounded-full border px-2.5 py-1 text-[10px] font-medium uppercase transition ${
                                            locked
                                              ? 'border-ink bg-ink text-canvas'
                                              : 'border-line bg-card text-ink-mute hover:text-ink'
                                          }`}
                                        >
                                          {slot.slice(0, 1)}
                                          
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                            </div>
                            {SLOTS.map((slot) => (
                              <MealSlot
                                key={`${day}-${slot}`}
                                day={day}
                                slot={slot}
                                items={slotItems(dayDoc?.[slot])}
                                portions={dayDoc?.portions?.[slot]}
                                householdSize={householdSize}
                                onPortionsChange={(recipeId, portions) =>
                                  handlePortions(day, slot, recipeId, portions, dateIso)
                                }
                                onAssign={(recipeId) => handleAssign(day, slot, recipeId, dateIso)}
                                onRemove={(recipeId) => handleRemove(day, slot, recipeId, dateIso)}
                                onPickRequest={() => handlePickRequest(day, slot, dateIso)}
                                disabled={updatePlanDays.isPending || createPlan.isPending}
                                readOnly={dateIso < todayIso}
                                className={
                                  dateIso === effectiveMobileDayIso
                                    ? undefined
                                    : 'max-sm:hidden'
                                }
                              />
                            ))}
                          </FragmentRow>
                        );
                      })}
                    </div>
                </div>

              </>
            )}

            <div
              role="group"
              aria-label="Use this plan"
              className="mt-5 flex min-w-0 flex-wrap items-center justify-between gap-3"
            >
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-ink-mute">
                  Use this plan
                </p>
                <p className="mt-0.5 text-xs text-ink-mute">
                  The grocery list uses the 7 days shown and counts servings.
                  The PDF lists the meals in those 7 days.
                </p>
              </div>
              <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-3">
                <Button
                  size="sm"
                  onClick={handleGenerateGrocery}
                  loading={genGrocery.isPending}
                  disabled={filledCount === 0}
                  title={
                    filledCount === 0
                      ? 'Add at least one meal first'
                      : 'Make a grocery list from the 7 days shown, counting servings'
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
          isLoading={loadingPlans || loadingPlan || sustainability.isLoading || sustainability.isFetching}
          isError={sustainability.isError}
          onRetry={() => void sustainability.refetch()}
          // History is keyed by the displayed rolling range, not the
          // calendar Monday, so the label matches the 7 days shown.
          weekStartIso={weekIso}
        />

        <RecipePickerModal
          open={Boolean(picker)}
          title={picker ? `Pick a recipe for ${picker.day} · ${picker.slot}` : ''}
          onClose={() => setPicker(null)}
          onPick={async (id) => {
            if (!picker) return;
            const target = picker;
            setPicker(null);
            await handleAssign(target.day, target.slot, id, target.dateIso);
          }}
        />

        {clearPrompt && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Clear planner"
            onClick={() => setClearPrompt(false)}
          >
            <div
              className="w-full max-w-md rounded-lg border border-line bg-card p-5 shadow-lg"
              onClick={(e) => e.stopPropagation()}
            >
              <h2 className="text-base font-semibold text-ink">Clear these 7 days?</h2>
              <p className="mt-2 text-sm text-ink-soft">
                All meals in the 7 days shown will be removed. Past days stay.
              </p>
              <div className="mt-5 flex flex-wrap justify-end gap-3">
                <Button variant="secondary" size="sm" onClick={() => setClearPrompt(false)}>
                  Cancel
                </Button>
                <Button variant="danger" size="sm" onClick={() => void handleClearWeek()}>
                  Clear 7 days
                </Button>
              </div>
            </div>
          </div>
        )}

        {templateSavePrompt && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Replace saved template"
            onClick={() => setTemplateSavePrompt(false)}
          >
            <div
              className="w-full max-w-md rounded-lg border border-line bg-card p-5 shadow-lg"
              onClick={(e) => e.stopPropagation()}
            >
              <h2 className="text-base font-semibold text-ink">Replace saved template?</h2>
              <p className="mt-2 text-sm text-ink-soft">
                You already have a template saved in this browser. Saving now
                replaces it with these 7 days.
              </p>
              <div className="mt-5 flex flex-wrap justify-end gap-3">
                <Button variant="secondary" size="sm" onClick={() => setTemplateSavePrompt(false)}>
                  Cancel
                </Button>
                <Button size="sm" onClick={handleSaveTemplate}>
                  Replace template
                </Button>
              </div>
            </div>
          </div>
        )}

        {aiExistingPrompt && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Meals already planned"
            onClick={() => setAiExistingPrompt(false)}
          >
            <div
              className="w-full max-w-md rounded-lg border border-line bg-card p-5 shadow-lg"
              onClick={(e) => e.stopPropagation()}
            >
              <h2 className="text-base font-semibold text-ink">Recipes already there</h2>
              <p className="mt-2 text-sm text-ink-soft">
                AI can replace meals in boxes it fills, or add only missing
                meals. Locked boxes stay as they are either way.
              </p>
              <div className="mt-4 flex flex-wrap justify-end gap-3">
                <Button variant="secondary" size="sm" onClick={() => setAiExistingPrompt(false)}>
                  Cancel
                </Button>
                <Button variant="secondary" size="sm" onClick={() => void runAiGenerate(true)}>
                  Replace
                </Button>
                <Button size="sm" onClick={() => void runAiGenerate(false)}>
                  Add missing only
                </Button>
              </div>
            </div>
          </div>
        )}

        {snackConfirm && (
          <SnackConfirmDialog
            title={snackConfirm.title}
            onConfirm={confirmSnackAssign}
            onCancel={() => setSnackConfirm(null)}
          />
        )}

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
