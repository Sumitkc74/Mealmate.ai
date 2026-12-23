import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { PantryItem, Recipe, Slot } from '@/types';
import { cn } from '@/lib/cn';
import { extractErrorMessage, resolveImageUrl } from '@/lib/api';
import { getImageAttribution } from '@/lib/imageAttribution';
import { wikimediaSrcSet, wikimediaThumbUrl } from '@/lib/imageSrcset';
import { FavoriteButton } from '@/components/recipes/FavoriteButton';
import { recipeLifecycleNotice } from '@/lib/recipeLifecycleNotice';
import { Button } from '@/components/ui/Button';
import { canonicalIngredientName } from '@/lib/ingredientMatch';
import { findAllergyConflict, type AllergyConflict } from '@/lib/allergens';
import { looksLikeFullMeal } from '@/lib/snackWarning';
import { AllergyConfirmDialog } from '@/components/planner/AllergyConfirmDialog';
import { SnackConfirmDialog } from '@/components/planner/SnackConfirmDialog';
import {
  MAX_ITEMS_PER_SLOT,
  MEAL_SLOTS,
  addItemToDays,
  normalizeMealPlan,
  slotItemId,
  slotItems,
} from '@/lib/mealPlanSlots';
import { DAYS_OF_WEEK, addDays, toIsoDate } from '@/lib/week';
import { useAuthStore } from '@/stores/authStore';
import { isGuestId, useGuestStore } from '@/stores/guestStore';
import {
  useCreateMealPlan,
  useMealPlans,
  useUpdatePlanDays,
} from '@/hooks/useMealPlans';

/** Tags to show: a tag that just repeats the cuisine adds nothing. */
// Shared with the recipe page; kept here so card and page agree.
// eslint-disable-next-line react-refresh/only-export-components
export function visibleRecipeTags(
  recipe: Pick<Recipe, 'cuisine' | 'tags'>
): string[] {
  const cuisine = (recipe.cuisine ?? '').trim().toLowerCase();
  if (!cuisine) return recipe.tags ?? [];
  return (recipe.tags ?? []).filter(
    (t) => t.trim().toLowerCase() !== cuisine
  );
}

export interface PantryMatch {
  matched: number;
  total: number;
  /** Whole percent of the recipe's ingredients found in the pantry. */
  percent: number;
  /** Recipe ingredient names (as written) not found in the pantry. */
  missing: string[];
}

/**
 * How much of a recipe the pantry already covers, by ingredient name
 * (canonical matching, so "garlic cloves" matches pantry "garlic").
 * Quantities are not compared. Null when there is no pantry to check
 * against or the recipe lists no ingredients.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function pantryMatchFor(
  recipe: Pick<Recipe, 'ingredients'>,
  pantry: PantryItem[] | undefined | null
): PantryMatch | null {
  if (!pantry || pantry.length === 0) return null;
  const inPantry = new Set(
    pantry.map((p) => canonicalIngredientName(p.ingredient)).filter(Boolean)
  );
  if (inPantry.size === 0) return null;
  const seen = new Set<string>();
  const missing: string[] = [];
  let matched = 0;
  for (const ing of recipe.ingredients ?? []) {
    const canonical = canonicalIngredientName(ing.name ?? '');
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);
    if (inPantry.has(canonical)) matched += 1;
    else missing.push(ing.name);
  }
  if (seen.size === 0) return null;
  return {
    matched,
    total: seen.size,
    percent: Math.round((matched / seen.size) * 100),
    missing,
  };
}

interface RecipeCardProps {
  recipe: Recipe;
  className?: string;
  /** First card on the page: load its image eagerly (LCP). */
  priority?: boolean;
  /** Pantry to score the card against; omit to hide the match line. */
  pantry?: PantryItem[];
}

const difficultyColors: Record<string, string> = {
  easy: 'bg-canvas text-text border border-line',
  medium: 'bg-canvas text-text border border-line',
  hard: 'bg-canvas text-text border border-line',
};

export function RecipeCard({ recipe, className, priority, pantry }: RecipeCardProps) {
  const total = (recipe.prepTime ?? 0) + (recipe.cookTime ?? 0);
  const [imageOk, setImageOk] = useState(true);
  const showImage = Boolean(recipe.imageUrl) && imageOk;
  const isAiGenerated = recipe.source === 'ai-generated';
  const tags = visibleRecipeTags(recipe);
  const match = pantryMatchFor(recipe, pantry);

  return (
    <div className={cn('group relative flex flex-col', className)}>
      <FavoriteButton
        recipeId={recipe.id}
        recipeTitle={recipe.title}
        className="absolute right-2.5 top-2.5 z-10 shadow-soft"
      />
      <Link
        to={`/recipes/${recipe.id}`}
        className="flex flex-1 flex-col overflow-hidden rounded-lg border border-line bg-card transition-colors hover:border-terracotta"
      >
      <div className="relative aspect-[16/10] w-full overflow-hidden bg-canvas">
        {showImage ? (
          <img
            src={wikimediaThumbUrl(recipe.imageUrl, 500) ?? resolveImageUrl(recipe.imageUrl)}
            srcSet={wikimediaSrcSet(recipe.imageUrl, [250, 330, 500, 960])}
            sizes="(max-width: 640px) calc(100vw - 2rem), (max-width: 1024px) calc(50vw - 2rem), 360px"
            alt={recipe.title}
            width={400}
            height={250}
            loading={priority ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : 'auto'}
            decoding="async"
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover transition-transform group-hover:scale-102"
            onError={() => setImageOk(false)}
          />
        ) : (
          <div className="flex h-full items-center justify-center font-serif text-xs text-text-muted">
            Recipe preview
          </div>
        )}
        {isAiGenerated && (
          <span
            className="absolute left-2.5 top-2.5 inline-flex items-center rounded border border-line bg-card/95 px-2 py-0.5 text-[10px] font-mono uppercase tracking-wide text-text"
            title="Drafted by MealMate AI: fully editable"
          >
            AI generated
          </span>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-2 p-4">
        <div className="flex items-start justify-between gap-2">
          <h3 className="line-clamp-2 font-serif text-base font-semibold text-text group-hover:text-terracotta transition-colors">
            {recipe.title}
          </h3>
          <span
            className={cn(
              'shrink-0 rounded px-1.5 py-0.5 text-[11px] font-mono capitalize',
              difficultyColors[recipe.difficulty] ?? 'bg-canvas text-text-muted border border-line'
            )}
          >
            {recipe.difficulty}
          </span>
        </div>

        {recipeLifecycleNotice(recipe) && (
          <p className="rounded border border-line bg-canvas px-2 py-1 text-xs text-text">
            {recipeLifecycleNotice(recipe)}
          </p>
        )}
        {recipe.description && (
          <p className="line-clamp-2 text-xs text-text-muted leading-relaxed">{recipe.description}</p>
        )}

        <div className="mt-auto flex items-center gap-2 pt-2 text-xs font-mono text-text-muted">
          <span>{total} min</span>
          <span>·</span>
          <span>{recipe.servings} servings</span>
          {recipe.cuisine && (
            <>
              <span>·</span>
              <span className="capitalize">{recipe.cuisine}</span>
            </>
          )}
        </div>

        {match && (
          <p className="text-xs font-mono text-text-muted">
            Pantry match {match.percent}% · {match.matched} of {match.total}{' '}
            ingredients
            {match.percent === 100 && (
              <span className="font-semibold text-text"> · Cookable now</span>
            )}
          </p>
        )}

        {tags.length > 0 && (
          <div className="flex flex-wrap gap-1 pt-1">
            {tags.slice(0, 3).map((t) => (
              <span
                key={t}
                className="rounded border border-line bg-canvas px-1.5 py-0.5 text-[10px] font-mono text-text-muted"
              >
                {t}
              </span>
            ))}
          </div>
        )}

        {showImage &&
          (() => {
            const attribution = getImageAttribution(recipe.imageUrl, recipe.imageSource, recipe.imageCredit);
            if (!attribution) return null;
            return (
              <p className="pt-1 text-[10px] text-text-muted">{attribution.label}</p>
            );
          })()}
        </div>
      </Link>
      <div className="pt-2">
        <AddToMealPlanButton recipe={recipe} variant="secondary" size="sm" className="w-full" />
      </div>
    </div>
  );
}

interface AddToMealPlanButtonProps {
  recipe: Recipe;
  variant?: 'primary' | 'secondary';
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * "Add to meal plan" with a day/meal picker, shared by the recipe card
 * and the recipe page. Guests write to the local guest plan; signed-in
 * users go through the same plan endpoints the planner uses. The
 * planner's allergy and heavy-snack warnings apply here too.
 */
export function AddToMealPlanButton({
  recipe,
  variant = 'primary',
  size = 'md',
  className,
}: AddToMealPlanButtonProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant={variant}
        size={size}
        className={className}
        aria-label={`Add ${recipe.title} to meal plan`}
        onClick={() => setOpen(true)}
      >
        Add to meal plan
      </Button>
      {open && (
        <AddToMealPlanDialog recipe={recipe} onClose={() => setOpen(false)} />
      )}
    </>
  );
}

const SLOT_LABELS: Record<string, string> = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  snacks: 'Snacks',
};

/** Monday (ISO date) of the week containing an ISO date. */
function mondayIsoFor(dateIso: string): string {
  const d = new Date(`${dateIso}T00:00:00Z`);
  return toIsoDate(addDays(d, -((d.getUTCDay() + 6) % 7)));
}

function AddToMealPlanDialog({
  recipe,
  onClose,
}: {
  recipe: Recipe;
  onClose: () => void;
}) {
  const user = useAuthStore((s) => s.user);
  const isAuthed = Boolean(user);
  const guestPlans = useGuestStore((s) => s.mealPlans);
  const guestAllergies = useGuestStore((s) => s.allergies);
  const guestCreatePlan = useGuestStore((s) => s.createMealPlan);
  const guestAssignSlot = useGuestStore((s) => s.assignSlot);

  // Only fetched while the picker is open (this dialog mounts on click).
  const { data: serverPlans, isLoading: plansLoading } = useMealPlans(isAuthed);
  const createPlan = useCreateMealPlan();
  const updatePlanDays = useUpdatePlanDays();

  // The next 7 days from today, like the planner's rolling week.
  const dates = useMemo(() => {
    const now = new Date();
    const today = new Date(
      Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
    );
    return Array.from({ length: 7 }, (_, i) => {
      const date = addDays(today, i);
      const day = DAYS_OF_WEEK[(date.getUTCDay() + 6) % 7]!;
      const label =
        i === 0
          ? `Today (${day})`
          : i === 1
            ? `Tomorrow (${day})`
            : `${day} ${date.toLocaleDateString(undefined, {
                month: 'short',
                day: 'numeric',
                timeZone: 'UTC',
              })}`;
      return { dateIso: toIsoDate(date), day, label };
    });
  }, []);
  const [dateIso, setDateIso] = useState(dates[0]!.dateIso);
  const [slot, setSlot] = useState<Slot>('dinner');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const [allergyConfirm, setAllergyConfirm] = useState<AllergyConflict | null>(
    null
  );
  const [snackConfirm, setSnackConfirm] = useState(false);

  const chosen = dates.find((d) => d.dateIso === dateIso) ?? dates[0]!;
  const allergies = isAuthed ? (user?.allergies ?? []) : guestAllergies;
  // A recipe saved in this browser has no server id to put in an
  // account plan; it moves to the account on sign-in.
  const guestRecipeOnAccount = isAuthed && isGuestId(recipe.id);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  function blockedMessage(items: unknown[]): string | null {
    if (items.some((item) => slotItemId(item) === recipe.id)) {
      return 'That recipe is already in this box.';
    }
    if (items.length >= MAX_ITEMS_PER_SLOT) {
      return `This box is full. You can add up to ${MAX_ITEMS_PER_SLOT} recipes in each box.`;
    }
    return null;
  }

  async function performAssign() {
    setBusy(true);
    setError(null);
    try {
      const monday = mondayIsoFor(chosen.dateIso);
      if (!isAuthed) {
        const existing = guestPlans.find(
          (p) => toIsoDate(new Date(p.weekStartDate)) === monday
        );
        if (existing) {
          const dayDoc = normalizeMealPlan(existing).days.find(
            (d) => d.day === chosen.day
          );
          const blocked = blockedMessage(slotItems(dayDoc?.[slot]));
          if (blocked) {
            setError(blocked);
            return;
          }
        }
        const plan = existing ?? guestCreatePlan(monday);
        guestAssignSlot(plan.id, chosen.day, slot, recipe);
      } else {
        const existing = (serverPlans ?? []).find(
          (p) => toIsoDate(new Date(p.weekStartDate)) === monday
        );
        const plan =
          existing ??
          (await createPlan.mutateAsync({ weekStartDate: monday }));
        const days = addItemToDays(plan.days, chosen.day, slot, recipe.id);
        if (!days) {
          const dayDoc = normalizeMealPlan(plan).days.find(
            (d) => d.day === chosen.day
          );
          setError(
            blockedMessage(slotItems(dayDoc?.[slot])) ??
              'Could not add that recipe.'
          );
          return;
        }
        await updatePlanDays.mutateAsync({
          planId: plan.id,
          days,
          version: typeof plan.version === 'number' ? plan.version : undefined,
        });
      }
      setAdded(
        `Added to ${chosen.day} ${SLOT_LABELS[slot]?.toLowerCase() ?? slot}.`
      );
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not add that recipe.'));
    } finally {
      setBusy(false);
    }
  }

  /** Allergy check first, mirroring the planner's warn-and-confirm. */
  function checkAllergyThenAssign() {
    if (allergies.length > 0) {
      const conflict = findAllergyConflict(
        (recipe.ingredients ?? []).map((i) => i.name),
        allergies
      );
      if (conflict) {
        setAllergyConfirm(conflict);
        return;
      }
    }
    void performAssign();
  }

  function handleAdd() {
    setError(null);
    if (slot === 'snacks' && looksLikeFullMeal(recipe)) {
      setSnackConfirm(true);
      return;
    }
    checkAllergyThenAssign();
  }

  const selectClass =
    'h-11 w-full rounded-xl border border-line-strong bg-card px-3 text-base text-ink sm:text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Add ${recipe.title} to meal plan`}
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-lg bg-card border border-line p-5 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="font-serif text-lg font-semibold text-ink">
          Add to meal plan
        </h3>
        {added ? (
          <>
            <p className="mt-2 text-sm text-ink-soft" role="status">
              {added}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={onClose}>
                Done
              </Button>
              <Link to="/planner">
                <Button size="sm">View planner</Button>
              </Link>
            </div>
          </>
        ) : guestRecipeOnAccount ? (
          <>
            <p className="mt-2 text-sm text-ink-soft">
              This recipe is saved in this browser only, so it cannot go in
              your account plan yet. It moves to your account when you sign
              in again.
            </p>
            <div className="mt-4 flex justify-end">
              <Button variant="secondary" size="sm" onClick={onClose}>
                Close
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="mt-1 text-sm text-ink-soft">
              Pick a day and meal for {recipe.title}. It goes into that box
              in your planner.
            </p>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label
                  className="text-sm font-medium text-ink-soft"
                  htmlFor="add-to-plan-day"
                >
                  Day
                </label>
                <select
                  id="add-to-plan-day"
                  value={dateIso}
                  onChange={(e) => setDateIso(e.target.value)}
                  className={selectClass}
                >
                  {dates.map((d) => (
                    <option key={d.dateIso} value={d.dateIso}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1.5">
                <label
                  className="text-sm font-medium text-ink-soft"
                  htmlFor="add-to-plan-meal"
                >
                  Meal
                </label>
                <select
                  id="add-to-plan-meal"
                  value={slot}
                  onChange={(e) => setSlot(e.target.value as Slot)}
                  className={selectClass}
                >
                  {MEAL_SLOTS.map((s) => (
                    <option key={s} value={s}>
                      {SLOT_LABELS[s]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {error && (
              <p role="alert" className="mt-3 text-sm text-red-700">
                {error}
              </p>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={onClose}>
                Cancel
              </Button>
              <Button
                size="sm"
                loading={busy || (isAuthed && plansLoading)}
                onClick={handleAdd}
              >
                Add to plan
              </Button>
            </div>
          </>
        )}
      </div>
      {snackConfirm && (
        <SnackConfirmDialog
          title={recipe.title}
          onCancel={() => setSnackConfirm(false)}
          onConfirm={() => {
            setSnackConfirm(false);
            checkAllergyThenAssign();
          }}
        />
      )}
      {allergyConfirm && (
        <AllergyConfirmDialog
          conflict={allergyConfirm}
          onCancel={() => setAllergyConfirm(null)}
          onConfirm={() => {
            setAllergyConfirm(null);
            void performAssign();
          }}
        />
      )}
    </div>
  );
}
