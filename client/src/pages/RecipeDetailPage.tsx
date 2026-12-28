import { useState, useMemo, useEffect, useRef } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { useDeleteRecipe, useRecipe, useRecipeLifecycle, type RecipeLifecycleAction } from '@/hooks/useRecipes';
import { recipeLifecycleNotice } from '@/lib/recipeLifecycleNotice';
import {
  CORE_NUTRITION_FIELDS,
  incompleteNutritionLabel,
} from '@/lib/nutritionCompleteness';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore, isGuestId, newGuestId } from '@/stores/guestStore';
import { api, extractErrorMessage, resolveImageUrl } from '@/lib/api';
import { wikimediaSrcSet, wikimediaThumbUrl } from '@/lib/imageSrcset';
import { getImageAttribution } from '@/lib/imageAttribution';
import { Skeleton } from '@/components/ui/Skeleton';
import { SimilarRecipes } from '@/components/recipes/SimilarRecipes';
import { FavoriteButton } from '@/components/recipes/FavoriteButton';
import { AiGeneratedBadge } from '@/components/recipes/AiGeneratedBadge';
import { IngredientSubstituteModal } from '@/components/recipes/IngredientSubstituteModal';
import { KitchenModeModal } from '@/components/recipes/KitchenModeModal';
import { CookedDeductModal } from '@/components/recipes/CookedDeductModal';
import { AddIngredientsToPantryModal } from '@/components/recipes/AddIngredientsToPantryModal';
import { MedicalDisclaimerBanner } from '@/components/ui/MedicalDisclaimerBanner';
import { scaleRecipe, extractInstructionTimers } from '@/lib/recipeScaler';
import {
  formatConvertedQuantity,
  loadUnitSystem,
  saveUnitSystem,
  type UnitSystem,
} from '@/lib/unitConversion';
import { loadRecipeNote, saveRecipeNote } from '@/lib/recipeNotes';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import {
  AddToMealPlanButton,
  visibleRecipeTags,
} from '@/components/recipes/RecipeCard';
import { pantryMatchFor } from '@/lib/ingredientMatch';
import { allergyConflictMessage, findAllergyConflict } from '@/lib/allergens';
import { recipeTotalMinutes } from '@/lib/recipeFilters';
import { canonicalIngredientName } from '@/lib/ingredientMatch';
import { categorizeIngredient } from '@/lib/guestPlan';
import { useAddGroceryItem } from '@/hooks/useGrocery';
import type { GroceryList } from '@/types';

/** Common allergens checked on the ingredient list, in display order. */
const ALLERGEN_CHECKS: Array<[string, string]> = [
  ['dairy', 'Dairy'],
  ['eggs', 'Egg'],
  ['fish', 'Fish'],
  ['shellfish', 'Shellfish'],
  ['peanuts', 'Peanuts'],
  ['tree-nuts', 'Tree nuts'],
  ['soy', 'Soy'],
  ['sesame', 'Sesame'],
  ['gluten', 'Wheat / Gluten'],
  ['alliums', 'Alliums (garlic, onion)'],
];

export function RecipeDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const isAuthed = useAuthStore((s) => Boolean(s.user));
  // Guest recipes (id starts with "guest-") live only in the browser; the
  // API query stays disabled for them and the store is the source of truth.
  const isGuestRecipe = !!id && isGuestId(id);
  const {
    data: serverRecipe,
    isLoading: serverLoading,
    isError: serverError,
    error: serverErrorObj,
  } = useRecipe(isGuestRecipe ? undefined : id);
  const guestRecipe = useGuestStore((s) =>
    isGuestRecipe && id ? s.recipes.find((r) => r.id === id) : undefined
  );
  const guestDeleteRecipe = useGuestStore((s) => s.deleteRecipe);
  const recipe = isGuestRecipe ? guestRecipe : serverRecipe;
  const isLoading = isGuestRecipe ? false : serverLoading;
  const isError = isGuestRecipe ? false : serverError;
  const error = serverErrorObj;

  usePageMetadata({
    title: recipe?.title ? `${recipe.title} | MealMate` : 'Recipe Details | MealMate',
    description: recipe?.description
      ? (recipe.description.length > 155 ? `${recipe.description.slice(0, 152)}...` : recipe.description)
      : 'Ingredients, serving sizes, cooking steps, timers, and nutrition for this recipe.',
  });

  const del = useDeleteRecipe();
  const lifecycle = useRecipeLifecycle();

  const [imageOk, setImageOk] = useState(true);
  const [subModalOpen, setSubModalOpen] = useState(false);
  const [kitchenModeOpen, setKitchenModeOpen] = useState(false);
  const [cookedModalOpen, setCookedModalOpen] = useState(false);
  const [addToPantryOpen, setAddToPantryOpen] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [selectedIng, setSelectedIng] = useState('');
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  // Ingredient checklist ticks (this visit only).
  const [checkedIngs, setCheckedIngs] = useState<ReadonlySet<number>>(new Set());
  const [groceryNote, setGroceryNote] = useState<string | null>(null);
  const [groceryBusy, setGroceryBusy] = useState(false);
  // Metric/imperial ingredient units, remembered in this browser.
  const [unitSystem, setUnitSystem] = useState<UnitSystem>(loadUnitSystem);
  // Personal note for this recipe, saved in this browser only.
  const [recipeNote, setRecipeNote] = useState('');
  const addGroceryItem = useAddGroceryItem();
  const guestPantry = useGuestStore((s) => s.pantry);
  const guestAllergies = useGuestStore((s) => s.allergies);
  const guestGroceryLists = useGuestStore((s) => s.groceryLists);
  const guestAddGroceryList = useGuestStore((s) => s.addGroceryList);
  const guestAddGroceryItem = useGuestStore((s) => s.addGroceryItem);

  useEffect(() => {
    setCheckedIngs(new Set());
    setGroceryNote(null);
    setRecipeNote(id ? loadRecipeNote(id) : '');
  }, [id]);

  // Dynamic Servings state
  const baseServings = recipe?.servings || 2;
  const [customServings, setCustomServings] = useState<number | null>(null);
  const currentServings = customServings ?? baseServings;

  // Scaled Recipe based on dynamic servings
  const displayRecipe = useMemo(() => {
    if (!recipe) return null;
    return scaleRecipe(recipe, currentServings);
  }, [recipe, currentServings]);

  // Cooking history for this recipe
  const recipeCookingHistory = useMemo(() => {
    if (!user?.cookingHistory || !recipe) return [];
    return user.cookingHistory.filter((h) => h.recipeId === recipe.id);
  }, [user?.cookingHistory, recipe]);

  // In-Instruction Active Timer state
  const [activeTimer, setActiveTimer] = useState<{
    seconds: number;
    total: number;
    label: string;
    running: boolean;
  } | null>(null);

  const timerIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Play audio chime when timer completes
  function playTimerFinishChime() {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, ctx.currentTime);
      osc.frequency.setValueAtTime(880, ctx.currentTime + 0.15);
      gain.gain.setValueAtTime(0.3, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.8);
      osc.start();
      osc.stop(ctx.currentTime + 0.8);
    } catch {
      // AudioContext unavailable or restricted — the chime is best-effort.
    }
  }

  // Active Timer countdown loop
  useEffect(() => {
    if (activeTimer && activeTimer.running && activeTimer.seconds > 0) {
      timerIntervalRef.current = setInterval(() => {
        setActiveTimer((prev) => {
          if (!prev) return null;
          if (prev.seconds <= 1) {
            if (timerIntervalRef.current !== null) clearInterval(timerIntervalRef.current);
            playTimerFinishChime();
            return { ...prev, seconds: 0, running: false };
          }
          return { ...prev, seconds: prev.seconds - 1 };
        });
      }, 1000);
    }
    return () => {
      if (timerIntervalRef.current !== null) clearInterval(timerIntervalRef.current);
    };
    // activeTimer is the value the effect reads; it already re-runs every
    // tick because activeTimer.seconds is a dep, so listing the object
    // itself does not change the re-run cadence.
  }, [activeTimer, activeTimer?.running, activeTimer?.seconds]);

  function showToast(msg: string) {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 4000);
  }

  if (isLoading) {
    return (
      <div className="space-y-5">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-[360px] w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (isError || !recipe || !displayRecipe) {
    return (
      <div className="rounded-md bg-red-50 px-4 py-4 text-sm text-red-700" role="alert">
        {extractErrorMessage(error, 'Recipe not found')}
        <div className="mt-3">
          <Link to="/recipes" className="font-medium text-red-800 underline">
            ← Back to recipes
          </Link>
        </div>
      </div>
    );
  }

  const isAdmin = user?.role === 'admin';
  const COMMUNITY_OWNER_ID = '000000000000000000000000';
  const isCommunity = recipe.createdBy && String(recipe.createdBy) === COMMUNITY_OWNER_ID;
  // Library recipes: only the admin edits or deletes directly. Everyone
  // else can suggest an edit, which the admin reviews. Guest recipes are
  // the viewer's own local recipes — they can edit/delete those freely.
  const canEditDirectly = Boolean(isGuestRecipe || isAdmin);
  const canDelete = canEditDirectly;
  const canSuggestEdit = !isGuestRecipe && !isAdmin;
  const total = recipeTotalMinutes(recipe);
  const showImage = Boolean(recipe.imageUrl) && imageOk;
  const tags = visibleRecipeTags(recipe);

  // Quantity-aware pantry coverage against the amounts shown for the
  // chosen servings. Missing and partial ingredients carry the amount
  // still needed, so the grocery button adds only the remainder.
  const pantry = isAuthed ? user?.pantry : guestPantry;
  const match = pantryMatchFor(displayRecipe, pantry);
  const missingIngs = match
    ? match.details
        .filter(
          (d) =>
            d.status === 'missing' || d.status === 'partial' || d.status === 'expired'
        )
        .map((d) => ({
          name: d.name,
          quantity: d.missingQuantity,
          unit: d.missingUnit,
        }))
    : [];

  // Allergens present in the ingredient list, plus a warning when one
  // clashes with the viewer's saved allergies.
  const ingredientNames = (recipe.ingredients ?? []).map((i) => i.name);
  const detectedAllergens = ALLERGEN_CHECKS.filter(
    ([group]) => findAllergyConflict(ingredientNames, [group]) !== null
  ).map(([, label]) => label);
  const savedAllergies = isAuthed ? (user?.allergies ?? []) : guestAllergies;
  const allergyConflict =
    savedAllergies.length > 0
      ? findAllergyConflict(ingredientNames, savedAllergies)
      : null;

  /**
   * Add the missing ingredients to the newest grocery list (items
   * already on it are skipped). Guests use their local list, created
   * on the spot if needed; signed-in lists come from the planner, so
   * with none yet the note points there instead of inventing one.
   */
  async function handleAddMissingToGrocery() {
    if (missingIngs.length === 0 || groceryBusy) return;
    setGroceryBusy(true);
    setGroceryNote(null);
    try {
      if (!isAuthed) {
        const target = [...guestGroceryLists].sort(
          (a, b) =>
            new Date(b.createdAt || 0).getTime() -
            new Date(a.createdAt || 0).getTime()
        )[0];
        const onList = new Set(
          (target?.items ?? []).map((it) =>
            canonicalIngredientName(it.ingredient)
          )
        );
        const toAdd = missingIngs.filter(
          (ing) => !onList.has(canonicalIngredientName(ing.name))
        );
        if (toAdd.length === 0) {
          setGroceryNote('Those ingredients are already on your grocery list.');
          return;
        }
        const items = toAdd.map((ing) => ({
          _id: newGuestId(),
          ingredient: ing.name,
          quantity:
            ing.quantity && ing.quantity > 0 ? ing.quantity : undefined,
          unit: ing.unit || undefined,
          category: categorizeIngredient(ing.name),
          checked: false,
        }));
        if (target) {
          for (const item of items) guestAddGroceryItem(target.id, item);
        } else {
          const now = new Date().toISOString();
          guestAddGroceryList({
            id: newGuestId(),
            user: 'guest',
            mealPlan: '',
            items,
            createdAt: now,
            updatedAt: now,
          });
        }
        setGroceryNote(
          `Added ${items.length} missing ingredient${items.length === 1 ? '' : 's'} to your grocery list.`
        );
        return;
      }
      const { data } = await api.get<{ items: GroceryList[] }>('/grocery');
      const target = [...(data.items ?? [])].sort(
        (a, b) =>
          new Date(b.createdAt || 0).getTime() -
          new Date(a.createdAt || 0).getTime()
      )[0];
      if (!target) {
        setGroceryNote(
          'You do not have a grocery list yet. Add this recipe to your meal plan, then make a list from the planner.'
        );
        return;
      }
      const onList = new Set(
        target.items.map((it) => canonicalIngredientName(it.ingredient))
      );
      const toAdd = missingIngs.filter(
        (ing) => !onList.has(canonicalIngredientName(ing.name))
      );
      if (toAdd.length === 0) {
        setGroceryNote('Those ingredients are already on your grocery list.');
        return;
      }
      for (const ing of toAdd) {
        await addGroceryItem.mutateAsync({
          listId: target.id,
          ingredient: ing.name,
          quantity:
            ing.quantity && ing.quantity > 0 ? ing.quantity : undefined,
          unit: ing.unit || undefined,
        });
      }
      setGroceryNote(
        `Added ${toAdd.length} missing ingredient${toAdd.length === 1 ? '' : 's'} to your grocery list.`
      );
    } catch (err) {
      setGroceryNote(
        extractErrorMessage(err, 'Could not update your grocery list.')
      );
    } finally {
      setGroceryBusy(false);
    }
  }

  // Guests can browse and cook along, but recording a cook needs an account.
  function handleCookedClick() {
    if (!isAuthed) {
      navigate('/login', {
        state: { from: `/recipes/${id}`, message: 'Sign in to track recipes you cook.' },
      });
      return;
    }
    setCookedModalOpen(true);
  }

  // Ingredient swaps are public: the knowledge-graph lookup needs no account.
  function handleSwapsClick(ingredientName: string) {
    setSelectedIng(ingredientName);
    setSubModalOpen(true);
  }

  async function handleLifecycle(action: RecipeLifecycleAction) {
    if (!recipe) return;
    try {
      await lifecycle.mutateAsync({ id: recipe.id, action });
    } catch (err) {
      setDeleteError(extractErrorMessage(err, 'Could not update this recipe'));
    }
  }

  async function handleDelete() {
    if (!recipe) return;
    setConfirmingDelete(false);
    if (isGuestRecipe) {
      guestDeleteRecipe(recipe.id);
      navigate('/recipes', { replace: true });
      return;
    }
    try {
      await del.mutateAsync({ id: recipe.id, slug: recipe.slug });
      navigate('/recipes', { replace: true });
    } catch (err) {
      setDeleteError(extractErrorMessage(err, 'Could not delete recipe'));
    }
  }

  return (
    <article className="-mt-3 space-y-6 sm:-mt-5 print:mt-0 print:space-y-4">
      {confirmingDelete && (
        <ConfirmDialog
          title="Delete recipe?"
          message={`Delete "${recipe.title}"? This cannot be undone.`}
          busy={del.isPending}
          onConfirm={() => void handleDelete()}
          onCancel={() => setConfirmingDelete(false)}
        />
      )}
      {deleteError && <Alert variant="error">{deleteError}</Alert>}
      {!isGuestRecipe && recipeLifecycleNotice(recipe) && (
        <Alert variant="warning">{recipeLifecycleNotice(recipe)}</Alert>
      )}
      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-6 right-6 z-50 flex items-center gap-3 rounded-lg bg-emerald-950 text-white px-5 py-3 shadow-lg border border-emerald-800 animate-slideUp print:hidden">
          <span className="text-sm font-medium">{toastMessage}</span>
          <button
            type="button"
            onClick={() => setToastMessage(null)}
            className="text-emerald-300 hover:text-white text-xs ml-2 font-semibold"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Floating Active Timer Widget */}
      {activeTimer && (
        <div className="sticky top-4 z-40 flex items-center justify-between rounded-lg bg-stone-900 text-white px-5 py-3 shadow-lg border border-stone-800 print:hidden">
          <div className="flex items-center gap-3">
            <div>
              <div className="text-xs text-stone-400">{activeTimer.label}</div>
              <div className="font-mono text-xl font-bold">
                {Math.floor(activeTimer.seconds / 60)}:
                {activeTimer.seconds % 60 < 10 ? '0' : ''}
                {activeTimer.seconds % 60}
                {activeTimer.seconds === 0 && (
                  <span className="ml-2.5 text-xs font-sans text-red-400 font-normal">
                    Time is up!
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() =>
                setActiveTimer((prev) => (prev ? { ...prev, running: !prev.running } : null))
              }
              className="px-3 py-1.5 rounded bg-stone-800 hover:bg-stone-700 text-xs font-semibold text-stone-200"
            >
              {activeTimer.running ? 'Pause' : 'Resume'}
            </button>
            <button
              type="button"
              onClick={() => setKitchenModeOpen(true)}
              className="px-3 py-1.5 rounded bg-emerald-700 hover:bg-emerald-600 text-xs font-semibold text-white"
            >
              Open Kitchen Mode
            </button>
            <button
              type="button"
              onClick={() => setActiveTimer(null)}
              className="p-1.5 text-stone-400 hover:text-white text-xs font-semibold"
              aria-label="Dismiss timer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="print:hidden">
        <Link to="/recipes" className="text-sm text-terracotta hover:underline font-medium">
          ← All recipes
        </Link>
      </div>

      <header className="flex flex-wrap items-start justify-between gap-x-5 gap-y-4">
        <div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
            <h1 className="font-serif text-3xl font-bold text-text">{recipe.title}</h1>
            <AiGeneratedBadge recipe={recipe} className="px-2.5 py-0.5 text-xs" />
            {isGuestRecipe && (
              <span
                className="inline-flex items-center rounded border border-line bg-canvas px-2.5 py-0.5 text-xs font-mono text-text-muted"
                title="This recipe is saved in this browser only — sign in to move it to your account."
              >
                Saved in this browser
              </span>
            )}
            {isCommunity && (
              <span
                className="inline-flex items-center rounded border border-line bg-canvas px-2.5 py-0.5 text-xs font-mono text-text-muted"
                title="This recipe belongs to the community. Suggested edits go to the admin for review."
              >
                Community recipe
              </span>
            )}
            {recipeCookingHistory.length > 0 && (
              <span className="inline-flex items-center rounded border border-line bg-canvas px-2.5 py-0.5 text-xs font-mono text-text-muted">
                Cooked {recipeCookingHistory.length}x
              </span>
            )}
          </div>
          {recipe.description && <p className="mt-3 text-sm text-text-muted leading-relaxed">{recipe.description}</p>}
          <p className="mt-2.5 text-xs text-text-muted print:hidden">
            Cooked this? Use “Mark as cooked” to save it to your history and
            remove the used ingredients from your pantry if they're there.
          </p>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2.5 print:hidden">
          <AddToMealPlanButton recipe={recipe} />
          <FavoriteButton recipeId={recipe.id} recipeTitle={recipe.title} />
          <Button
            type="button"
            variant="secondary"
            onClick={handleCookedClick}
            className="flex items-center gap-1.5"
            title="Records that you cooked this and can remove the used ingredients from your pantry."
          >
            <span>Mark as cooked</span>
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => setAddToPantryOpen(true)}
            className="flex items-center gap-1.5"
            title="Add this recipe's ingredients to your pantry"
          >
            <span>Add ingredients to pantry</span>
          </Button>

          {/* Kitchen Mode launch button */}
          <Button
            type="button"
            onClick={() => setKitchenModeOpen(true)}
            className="flex items-center gap-1.5 bg-ink hover:bg-terracotta text-canvas font-medium"
          >
            <span>Kitchen Mode</span>
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => window.print()}
            className="flex items-center gap-1.5"
            title="Print this recipe"
          >
            <span>Print</span>
          </Button>

          {canEditDirectly && (
            <div className="flex flex-wrap gap-2.5">
              <Link to={`/recipes/${recipe.id}/edit`}>
                <Button variant="secondary" size="sm">
                  Edit
                </Button>
              </Link>
              {isAdmin && !recipe.deletionScheduledAt && (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={lifecycle.isPending}
                  onClick={() => void handleLifecycle(recipe.archivedAt ? 'unarchive' : 'archive')}
                >
                  {recipe.archivedAt ? 'Unarchive' : 'Archive'}
                </Button>
              )}
              {isAdmin && !recipe.deletionScheduledAt && (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={lifecycle.isPending}
                  onClick={() => void handleLifecycle('schedule-deletion')}
                >
                  Schedule deletion
                </Button>
              )}
              {isAdmin && recipe.deletionScheduledAt && (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={lifecycle.isPending}
                  onClick={() => void handleLifecycle('cancel-deletion')}
                >
                  Cancel deletion
                </Button>
              )}
              {canDelete && (
                <Button variant="danger" size="sm" loading={del.isPending} onClick={() => setConfirmingDelete(true)}>
                  {isAdmin ? 'Delete now' : 'Delete'}
                </Button>
              )}
            </div>
          )}
          {canSuggestEdit && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                if (!isAuthed) {
                  navigate('/login', {
                    state: {
                      from: `/recipes/${recipe.id}/edit`,
                      message: 'Sign in to suggest an edit to this recipe.',
                    },
                  });
                  return;
                }
                navigate(`/recipes/${recipe.id}/edit`);
              }}
            >
              Suggest an edit
            </Button>
          )}
        </div>
      </header>

      <div className="overflow-hidden rounded-lg bg-canvas border border-line">
        {showImage ? (
          <img
            src={wikimediaThumbUrl(recipe.imageUrl, 960) ?? resolveImageUrl(recipe.imageUrl)}
            srcSet={wikimediaSrcSet(recipe.imageUrl, [500, 960, 1280])}
            sizes="(max-width: 768px) 100vw, 800px"
            alt={recipe.title}
            width={800}
            height={360}
            loading="eager"
            fetchPriority="high"
            decoding="async"
            referrerPolicy="no-referrer"
            className="aspect-[16/10] max-h-[420px] w-full object-cover object-center print:aspect-auto print:h-48"
            onError={() => setImageOk(false)}
          />
        ) : (
          <div className="flex aspect-[16/10] max-h-[420px] items-center justify-center font-serif text-sm text-text-muted">
            Recipe preview image
          </div>
        )}
      </div>
      {showImage &&
        (() => {
          const attribution = getImageAttribution(recipe.imageUrl, recipe.imageSource, recipe.imageCredit);
          if (!attribution) return null;
          return (
            <p className="text-[11px] text-text-muted print:hidden">
              {attribution.href ? (
                <a
                  href={attribution.href}
                  target="_blank"
                  rel="noreferrer"
                  className="hover:underline"
                >
                  {attribution.label}
                </a>
              ) : (
                attribution.label
              )}
            </p>
          );
        })()}

      <div className="flex flex-wrap items-center gap-2.5 text-xs font-mono text-text-muted">
        <span className="rounded border border-line bg-card px-3 py-1.5">Prep: {recipe.prepTime} min</span>
        <span className="rounded border border-line bg-card px-3 py-1.5">Cook: {recipe.cookTime} min</span>
        <span className="rounded border border-line bg-card px-3 py-1.5">Total: {total} min</span>
        <span className="rounded border border-line bg-card px-3 py-1.5">{currentServings} servings</span>
        <span className="rounded border border-line bg-card px-3 py-1.5 capitalize">Difficulty: {recipe.difficulty}</span>
        {recipe.cuisine && (
          <span className="rounded border border-line bg-card px-3 py-1.5 capitalize">Cuisine: {recipe.cuisine}</span>
        )}
      </div>

      {tags.length > 0 && (
        <div className="flex flex-wrap gap-2.5 print:hidden">
          {tags.map((t) => (
            <Link
              key={t}
              to={`/recipes?tag=${encodeURIComponent(t)}`}
              aria-label={`Search recipes tagged ${t}`}
              className="rounded-full bg-brand-50 px-3 py-1.5 text-xs font-medium text-brand-700 hover:bg-brand-100 hover:underline"
            >
              #{t}
            </Link>
          ))}
        </div>
      )}

      {allergyConflict && (
        <Alert variant="warning">
{allergyConflictMessage(allergyConflict)}
        </Alert>
      )}
      <p className="text-xs text-text-muted">
        {detectedAllergens.length > 0 ? (
          <>
            <span className="font-semibold text-text">Contains:</span>{' '}
            {detectedAllergens.join(', ')}.{' '}
          </>
        ) : (
          <>No common allergens detected in the ingredient list. </>
        )}
        Checked from the ingredients above — always read labels if you have
        an allergy.
      </p>

      {/* Previous Cooking History & Notes */}
      {recipeCookingHistory.length > 0 && (
        <section className="rounded-lg border border-line bg-card p-5 print:hidden">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-text">
                You've cooked this {recipeCookingHistory.length} {recipeCookingHistory.length === 1 ? 'time' : 'times'}!
              </h3>
            </div>
            <span className="text-xs text-text-muted font-mono">
              Last cooked:{' '}
              {new Date(
                recipeCookingHistory[recipeCookingHistory.length - 1]!.cookedAt
              ).toLocaleDateString(undefined, {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              })}
            </span>
          </div>

          {recipeCookingHistory.some((h) => h.notes || h.rating) && (
            <div className="mt-4 space-y-3 border-t border-line pt-3.5 text-xs">
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                Your Chef Notes
              </h4>
              {recipeCookingHistory
                .filter((h) => h.notes || h.rating)
                .slice(-2)
                .reverse()
                .map((entry, idx) => (
                  <div
                    key={idx}
                    className="flex flex-col gap-1.5 rounded bg-canvas p-3.5 border border-line"
                  >
                    <div className="flex items-center justify-between">
                      {entry.rating ? (
                        <span className="text-terracotta font-mono text-xs">
                          Rating: {entry.rating}/5
                        </span>
                      ) : (
                        <span className="text-text-muted text-[10px]">No rating</span>
                      )}
                      <span className="text-[10px] text-text-muted">
                        {new Date(entry.cookedAt).toLocaleDateString()}
                      </span>
                    </div>
                    {entry.notes && (
                      <p className="text-text italic">
                        "{entry.notes}"
                      </p>
                    )}
                  </div>
                ))}
            </div>
          )}
        </section>
      )}

      {/* Nutrition (per serving) — missing core fields are labelled
          incomplete, never silently dropped or shown as zero. */}
      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-gray-900">Nutrition (per serving)</h2>
          {recipe.nutrition && currentServings !== baseServings && (
            <span className="text-xs text-gray-500">
              Total for {currentServings} servings available
            </span>
          )}
        </div>
        {incompleteNutritionLabel(recipe.nutrition) && (
          <p
            role="status"
            className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
          >
            {incompleteNutritionLabel(recipe.nutrition)}
          </p>
        )}
        <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          {CORE_NUTRITION_FIELDS.map((k) => {
            const v = recipe.nutrition?.[k];
            const unit = k === 'calories' ? 'kcal' : 'g';
            return (
              <div key={k} className="rounded-md bg-gray-50 p-3.5">
                <dt className="text-xs uppercase text-gray-500">{k}</dt>
                <dd className="text-base font-semibold text-gray-900">
                  {typeof v === 'number' && Number.isFinite(v) ? (
                    <>
                      {v} {unit}
                      {currentServings !== baseServings && (
                        <span className="block text-[11px] font-normal text-gray-500">
                          Total: {Math.round(v * currentServings)} {unit}
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="text-sm font-normal text-amber-800">
                      Not available
                    </span>
                  )}
                </dd>
              </div>
            );
          })}
          {(['fiber', 'sugar', 'sodium'] as const)
            .filter((k) => typeof recipe.nutrition?.[k] === 'number')
            .map((k) => {
              const v = recipe.nutrition![k]!;
              const unit = k === 'sodium' ? 'mg' : 'g';
              return (
                <div key={k} className="rounded-md bg-gray-50 p-3.5">
                  <dt className="text-xs uppercase text-gray-500">{k}</dt>
                  <dd className="text-base font-semibold text-gray-900">
                    {v} {unit}
                    {currentServings !== baseServings && (
                      <span className="block text-[11px] font-normal text-gray-500">
                        Total: {Math.round(v * currentServings)} {unit}
                      </span>
                    )}
                  </dd>
                </div>
              );
            })}
        </dl>
      </section>

      <div className="print:hidden">
        <MedicalDisclaimerBanner compact />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[2fr,3fr] print:block">
        {/* Ingredients section with Dynamic Servings Stepper */}
        <section className="rounded-lg border border-line bg-card p-5 print:mb-6 print:border-0 print:p-0 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
            <div>
              <h2 className="text-lg font-semibold text-text">Ingredients</h2>
              <p className="text-xs text-text-muted">
                Scaled dynamically for {currentServings} {currentServings === 1 ? 'serving' : 'servings'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 print:hidden">
              <div
                className="inline-flex items-center rounded border border-line bg-canvas p-0.5"
                role="group"
                aria-label="Ingredient units"
              >
                {(['metric', 'imperial'] as const).map((system) => (
                  <button
                    key={system}
                    type="button"
                    aria-pressed={unitSystem === system}
                    onClick={() => {
                      setUnitSystem(system);
                      saveUnitSystem(system);
                    }}
                    className={
                      unitSystem === system
                        ? 'h-7 rounded bg-card px-2.5 text-xs font-semibold capitalize text-text'
                        : 'h-7 rounded px-2.5 text-xs font-medium capitalize text-text-muted hover:text-text'
                    }
                  >
                    {system}
                  </button>
                ))}
              </div>
            </div>

            {/* Servings Stepper Controls */}
            <div className="flex flex-wrap items-center gap-2.5 print:hidden">
              <div className="inline-flex items-center rounded border border-line bg-canvas p-0.5">
                <button
                  type="button"
                  onClick={() => setCustomServings(Math.max(1, currentServings - 1))}
                  disabled={currentServings <= 1}
                  aria-label="Decrease servings"
                  className="h-7 w-7 rounded bg-card text-sm font-bold text-text hover:bg-canvas disabled:opacity-30 disabled:hover:bg-card"
                >
                  −
                </button>
                <span className="px-2.5 text-xs font-mono font-semibold text-text min-w-[28px] text-center">
                  {currentServings}
                </span>
                <button
                  type="button"
                  onClick={() => setCustomServings(currentServings + 1)}
                  aria-label="Increase servings"
                  className="h-7 w-7 rounded bg-card text-sm font-bold text-text hover:bg-canvas"
                >
                  +
                </button>
              </div>

              {currentServings !== baseServings && (
                <button
                  type="button"
                  onClick={() => setCustomServings(baseServings)}
                  className="text-xs font-medium text-terracotta hover:underline"
                >
                  Reset ({baseServings})
                </button>
              )}
            </div>
          </div>

          <div className="mt-3 flex justify-end print:hidden">
            <button
              type="button"
              onClick={() => handleSwapsClick('')}
              className="text-xs font-semibold text-terracotta hover:underline"
            >
              Ingredient Swaps
            </button>
          </div>

          <p className="mt-2.5 text-xs text-text-muted print:hidden">
            Check ingredients off as you get them ready.
          </p>
          <ul className="mt-4 space-y-2.5 text-sm">
            {displayRecipe.ingredients.map((ing, i) => (
              <li
                key={i}
                className="flex items-center justify-between gap-3 border-b border-line py-2.5"
              >
                <div className="flex items-center gap-2.5">
                  <input
                    type="checkbox"
                    checked={checkedIngs.has(i)}
                    onChange={() =>
                      setCheckedIngs((prev) => {
                        const next = new Set(prev);
                        if (next.has(i)) next.delete(i);
                        else next.add(i);
                        return next;
                      })
                    }
                    aria-label={`Mark ${ing.name} as ready`}
                    className="h-4 w-4 shrink-0 rounded border-line-strong text-brand-600 focus:ring-brand-500 cursor-pointer print:hidden"
                  />
                  <span
                    className={
                      checkedIngs.has(i)
                        ? 'text-text-muted line-through'
                        : 'text-text'
                    }
                  >
                    {ing.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleSwapsClick(ing.name)}
                    title={`Find substitutions for ${ing.name}`}
                    className="text-[11px] text-text-muted hover:text-terracotta hover:underline font-mono print:hidden"
                  >
                    swap?
                  </button>
                </div>
                <span className="font-mono text-xs text-text-muted">
                  {formatConvertedQuantity(ing.quantity, ing.unit, unitSystem, ing.name)}
                </span>
              </li>
            ))}
          </ul>

          <div className="mt-5 border-t border-line pt-4 print:hidden">
            {!match ? (
              <p className="text-xs text-text-muted">
                Add what you have on the{' '}
                <Link to="/pantry" className="font-medium text-terracotta hover:underline">
                  Pantry page
                </Link>{' '}
                to see which ingredients you are missing.
              </p>
            ) : missingIngs.length === 0 ? (
              <p className="text-xs text-text-muted">
                Pantry match {match.percent}% — you have every ingredient.
                {match.nameOnly.length > 0 && (
                  <>
                    {' '}
                    Amounts not checked for {match.nameOnly.join(', ')} (no
                    quantity to compare).
                  </>
                )}
              </p>
            ) : (
              <>
                <p className="text-xs text-text-muted">
                  Pantry match {match.percent}% ·{' '}
                  {match.details
                    .filter(
                      (d) =>
                        d.status === 'missing' ||
                        d.status === 'partial' ||
                        d.status === 'expired'
                    )
                    .map((d) =>
                      d.status === 'partial'
                        ? `${d.name}: need ${d.missingAmount} more`
                        : d.status === 'expired'
                          ? `${d.name}: only expired stock in your pantry`
                          : d.missingAmount
                            ? `${d.name}: need ${d.missingAmount}`
                            : d.name
                    )
                    .join(' · ')}
                  {match.nameOnly.length > 0 && (
                    <>
                      {' '}
                      · Amounts not checked for {match.nameOnly.join(', ')}.
                    </>
                  )}
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="mt-2"
                  loading={groceryBusy}
                  onClick={() => void handleAddMissingToGrocery()}
                >
                  Add missing to grocery list ({missingIngs.length})
                </Button>
              </>
            )}
            {groceryNote && (
              <p className="mt-2 text-xs text-text" role="status">
                {groceryNote}{' '}
                <Link to="/grocery" className="font-medium text-terracotta hover:underline">
                  View grocery list
                </Link>
              </p>
            )}
          </div>
        </section>

        {/* Instructions with Smart Timers */}
        <section className="rounded-lg border border-line bg-card p-5 print:border-0 print:p-0 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
            <h2 className="text-lg font-semibold text-text">Instructions</h2>
            <button
              type="button"
              onClick={() => setKitchenModeOpen(true)}
              className="text-xs font-semibold text-terracotta hover:underline print:hidden"
            >
              Hands-Free Mode
            </button>
          </div>

          <ol className="mt-4 space-y-4 text-sm">
            {displayRecipe.instructions.map((step, i) => {
              const detectedTimers = extractInstructionTimers(step);

              return (
                <li key={i} className="flex gap-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-100 text-xs font-bold text-brand-700">
                    {i + 1}
                  </span>
                  <div className="flex-1 space-y-2">
                    <p className="leading-relaxed text-gray-700">{step}</p>
                    {detectedTimers.length > 0 && (
                      <div className="flex flex-wrap gap-2 pt-1.5 print:hidden">
                        {detectedTimers.map((timer, tIdx) => (
                          <button
                            key={tIdx}
                            type="button"
                            onClick={() =>
                              setActiveTimer({
                                seconds: timer.seconds,
                                total: timer.seconds,
                                label: `Step ${i + 1} (${timer.label})`,
                                running: true,
                              })
                            }
                            className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1 text-xs font-medium text-amber-800 border border-amber-200 hover:bg-amber-100 transition"
                          >
                            <span>⏱️</span>
                            <span>Start {timer.label} timer</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      </div>


      <section className="rounded-lg border border-line bg-card p-5 print:border-0 print:p-0 sm:p-6">
        <h2 className="text-lg font-semibold text-text">Your notes</h2>
        <p className="mt-1.5 text-xs text-text-muted print:hidden">
          Saved in this browser only, just for this recipe.
        </p>
        <label className="sr-only" htmlFor="recipe-note">
          Your notes for this recipe
        </label>
        <textarea
          id="recipe-note"
          value={recipeNote}
          onChange={(e) => {
            setRecipeNote(e.target.value);
            if (id) saveRecipeNote(id, e.target.value);
          }}
          rows={3}
          placeholder="e.g. Less salt next time, kids loved it…"
          className="mt-4 w-full rounded-xl border border-line-strong bg-card px-3.5 py-3 text-base text-ink outline-none transition placeholder:text-ink-mute focus:border-brand-500 focus:ring-2 focus:ring-brand-200 sm:text-sm print:hidden"
        />
        {recipeNote.trim() && (
          <p className="mt-2 hidden whitespace-pre-wrap text-sm text-text print:block">
            {recipeNote}
          </p>
        )}
      </section>

      {/* Similar recipes is AI recommender scope, and guest recipes have no
          server slug, so it is hidden for guest recipes. */}
      {!isGuestRecipe && recipe.slug ? (
        <div className="print:hidden">
          <SimilarRecipes slug={recipe.slug} currentRecipe={recipe} />
        </div>
      ) : (
        <section className="rounded-lg border border-line bg-card p-5 print:hidden sm:p-6">
          <h2 className="text-lg font-semibold text-text">Similar recipes</h2>
          <p className="mt-1.5 text-sm text-text-muted">
            AI suggestions need an account — sign in to see similar recipes.
          </p>
        </section>
      )}

      {/* Modals */}
      <IngredientSubstituteModal
        isOpen={subModalOpen}
        onClose={() => setSubModalOpen(false)}
        initialIngredient={selectedIng}
      />

      <KitchenModeModal
        isOpen={kitchenModeOpen}
        onClose={() => setKitchenModeOpen(false)}
        recipe={displayRecipe}
      />

      <AddIngredientsToPantryModal
        isOpen={addToPantryOpen}
        onClose={() => setAddToPantryOpen(false)}
        recipeTitle={recipe.title}
        ingredients={displayRecipe.ingredients}
        servings={currentServings}
      />

      <CookedDeductModal
        isOpen={cookedModalOpen}
        onClose={() => setCookedModalOpen(false)}
        recipeId={recipe.id}
        recipeTitle={recipe.title}
        recipeIngredients={displayRecipe.ingredients}
        servingsCooked={currentServings}
        nutritionPerServing={recipe.nutrition}
        onDeducted={(count) => {
          showToast(
            count > 0
              ? `Saved to your cooking history — ${count} pantry items removed.`
              : 'Saved to your cooking history!'
          );
        }}
      />
    </article>
  );
}
