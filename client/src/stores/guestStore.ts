import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type {
  CookingHistoryEntry,
  DayName,
  GroceryCategory,
  GroceryList,
  MealPlan,
  MealPlanDay,
  PantryItem,
  Recipe,
  Slot,
} from '@/types';
import type { RecipeInput } from '@/hooks/useRecipes';
import { DAYS_OF_WEEK } from '@/lib/week';
import {
  MEAL_SLOTS,
  addItemToDays,
  emptyMealPlanDay,
  normalizeMealPlan,
  pruneDayPortions,
  removeItemFromDays,
  setPortionsInDays,
  slotItemId,
  slotItems,
} from '@/lib/mealPlanSlots';

/**
 * Local-only guest data. Guests can try the planner, pantry, grocery lists
 * and recipe adding without an account; everything lives in this browser
 * (localStorage) and never touches the server. When the guest signs in,
 * `migrateGuestData` (lib/guestMigration) pushes it to their account and
 * this store is cleared.
 *
 * Ids are prefixed `guest-` so guest records can never collide with server
 * ids and can be recognised anywhere in the UI.
 */
export function newGuestId(): string {
  const uuid =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `guest-${uuid}`;
}

export function isGuestId(id: string | undefined | null): boolean {
  return Boolean(id && id.startsWith('guest-'));
}

export function isGuestRecipe(recipe: Pick<Recipe, 'id'> | undefined | null): boolean {
  return Boolean(recipe && isGuestId(recipe.id));
}

/**
 * Key for the durable migration id maps. Scoped by account: a server id
 * created while migrating into account A must never be reused when the
 * same guest data later migrates into account B (it would link B's plan
 * to A's recipe/plan). Legacy unscoped entries (bare guest id) are
 * ignored by migration — their owning account is unprovable.
 */
export function migratedIdKey(accountId: string, guestId: string): string {
  return `${accountId}:${guestId}`;
}

export interface GuestMigrationIssue {
  id: string;
  recipeId: string;
  title: string;
  reason: string;
  imageUrl?: string;
  accountId?: string;
  createdAt: string;
}

/** Tags are stored in one canonical case so filters never miss on case. */
export function normalizeTags(tags: string[] | undefined): string[] {
  return [...new Set((tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))];
}

function slugify(title: string): string {
  return title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function emptyDays(): MealPlanDay[] {
  return DAYS_OF_WEEK.map((day) => emptyMealPlanDay(day));
}

export function emptyGuestPlan(weekStartDate: string): MealPlan {
  const now = new Date().toISOString();
  return {
    id: newGuestId(),
    user: 'guest',
    weekStartDate,
    days: emptyDays(),
    createdAt: now,
    updatedAt: now,
  };
}

function toGuestRecipe(input: RecipeInput): Recipe {
  const id = newGuestId();
  const now = new Date().toISOString();
  return {
    id,
    slug: `${slugify(input.title) || 'recipe'}-${id.slice(6, 14)}`,
    title: input.title,
    description: input.description,
    ingredients: input.ingredients,
    instructions: input.instructions,
    prepTime: input.prepTime,
    cookTime: input.cookTime,
    totalTime: input.prepTime + input.cookTime,
    servings: input.servings,
    cuisine: input.cuisine,
    tags: normalizeTags(input.tags),
    difficulty: input.difficulty ?? 'medium',
    nutrition: input.nutrition,
    imageUrl: input.imageUrl,
    imageCredit: input.imageCredit,
    source: 'user',
    createdBy: 'guest',
    createdAt: now,
    updatedAt: now,
  };
}

const SHELF_LIFE_DAYS: Record<string, number> = {
  produce: 5,
  dairy: 7,
  meat: 3,
  seafood: 2,
  bakery: 5,
  frozen: 180,
  pantry: 90,
  beverages: 30,
  snacks: 60,
  spices: 365,
  other: 14,
};

interface GuestState {
  pantry: PantryItem[];
  /** People usually cooked for (1-8); default servings to cook. */
  householdSize?: number;
  dietaryPreferences: string[];
  cookingHistory: CookingHistoryEntry[];
  allergies: string[];
  mealPlans: MealPlan[];
  groceryLists: GroceryList[];
  recipes: Recipe[];
  /**
   * Guest plan id -> server plan id for plans already migrated. Durable
   * (persisted): a grocery list whose regeneration failed stays local after
   * its plan was migrated and deleted, and the next run needs the server
   * plan id to regenerate it — the in-memory planIdMap of that run is gone
   * by then. Entries are dropped once no local list references the plan.
   */
  migratedPlanIds: Record<string, string>;
  /**
   * Guest recipe id -> server recipe id for recipes already migrated.
   * Durable (persisted): a recipe kept because its plan was kept (the
   * plan could not be posted while another of its recipes had failed)
   * stays in the guest store for a later retry, and without this map the
   * retry would re-upload it, creating a second server copy. Entries are
   * dropped once the recipe itself is removed from the guest store.
   */
  migratedRecipeIds: Record<string, string>;
  /**
   * Durable record of guest items that could not migrate (e.g. a recipe
   * whose image URL the server cannot accept). The item itself is kept
   * in the store; this record stops every later sign-in re-reporting
   * the same failure, and is cleared when the recipe is edited/deleted.
   */
  migrationIssues: GuestMigrationIssue[];

  // Pantry
  addPantryItem: (item: PantryItem) => void;
  removePantryItem: (idx: number) => void;
  clearPantry: () => void;
  clearAllergies: () => void;
  clearDietaryPreferences: () => void;
  addCookingHistoryEntry: (entry: CookingHistoryEntry) => void;
  setCookingHistory: (entries: CookingHistoryEntry[]) => void;
  setPantry: (items: PantryItem[]) => void;
  setHouseholdSize: (size: number | undefined) => void;
  addTag: (field: 'dietaryPreferences' | 'allergies', value: string) => void;
  removeTag: (field: 'dietaryPreferences' | 'allergies', value: string) => void;
  toggleTag: (field: 'dietaryPreferences' | 'allergies', value: string) => void;

  // Meal plans
  createMealPlan: (weekStartDate: string) => MealPlan;
  /**
   * Add a recipe to a box (appended; duplicates and a full box are
   * ignored). Passing null clears the whole box — use removeSlotItem
   * to take out just one recipe.
   */
  assignSlot: (planId: string, day: DayName, slot: Slot, recipe: Recipe | null) => void;
  removeSlotItem: (planId: string, day: DayName, slot: Slot, recipeId: string) => void;
  /** Set servings to cook (1-8) for one planned recipe; null = default. */
  setSlotPortions: (
    planId: string,
    day: DayName,
    slot: Slot,
    recipeId: string,
    portions: number | null
  ) => void;
  deleteMealPlan: (planId: string) => void;
  recordMigratedPlan: (guestPlanId: string, serverPlanId: string, accountId: string) => void;
  forgetMigratedPlan: (guestPlanId: string, accountId?: string) => void;

  // Grocery lists
  addGroceryList: (list: GroceryList) => void;
  /**
   * Insert a generated list, or update the existing list for the same
   * meal plan (keeping its id/createdAt and dropping duplicate lists for
   * that plan). Returns the id to navigate to.
   */
  upsertGroceryList: (list: GroceryList) => string;
  updateGroceryItem: (
    listId: string,
    itemId: string,
    patch: {
      checked?: boolean;
      quantity?: number;
      unit?: string;
      category?: GroceryCategory;
      portions?: number;
    }
  ) => void;
  addGroceryItem: (listId: string, item: GroceryList['items'][number]) => void;
  deleteGroceryList: (listId: string) => void;
  setAllGroceryItemsChecked: (listId: string, checked: boolean) => void;
  transferCheckedToPantry: (listId: string) => { count: number };

  // Recipes
  addRecipe: (input: RecipeInput) => Recipe;
  updateRecipe: (id: string, input: Partial<RecipeInput>) => Recipe | null;
  deleteRecipe: (id: string) => void;
  recordMigratedRecipe: (guestRecipeId: string, serverRecipeId: string, accountId: string) => void;
  recordMigrationIssue: (issue: Omit<GuestMigrationIssue, 'id' | 'createdAt'>) => void;
  forgetMigratedRecipe: (guestRecipeId: string, accountId?: string) => void;

  clearAll: () => void;
}

export const useGuestStore = create<GuestState>()(
  persist(
    (set, get) => ({
      pantry: [],
      dietaryPreferences: [],
      cookingHistory: [],
      allergies: [],
      mealPlans: [],
      groceryLists: [],
      recipes: [],
      migratedPlanIds: {},
      migratedRecipeIds: {},
      migrationIssues: [],

      addPantryItem: (item) => set((s) => ({ pantry: [...s.pantry, item] })),
      removePantryItem: (idx) =>
        set((s) => ({ pantry: s.pantry.filter((_, i) => i !== idx) })),
      clearPantry: () => set({ pantry: [] }),
      clearAllergies: () => set({ allergies: [] }),
      clearDietaryPreferences: () => set({ dietaryPreferences: [] }),
      // Cap at the account limit (500): trim oldest instead of bricking.
      addCookingHistoryEntry: (entry) =>
        set((s) => ({ cookingHistory: [...s.cookingHistory, entry].slice(-500) })),
      setCookingHistory: (entries) => set({ cookingHistory: entries.slice(-500) }),
      setPantry: (items) => set({ pantry: items }),
      setHouseholdSize: (size) => set({ householdSize: size }),

      addTag: (field, value) => {
        const cleaned = value.trim().toLowerCase();
        if (!cleaned) return;
        set((s) => {
          const current = s[field] ?? [];
          if (current.some((v) => v.toLowerCase() === cleaned)) return s;
          return { [field]: [...current, cleaned] } as Partial<GuestState>;
        });
      },
      removeTag: (field, value) => {
        const cleaned = value.trim().toLowerCase();
        set((s) => ({
          [field]: (s[field] ?? []).filter((v) => v.toLowerCase() !== cleaned),
        }) as Partial<GuestState>);
      },
      toggleTag: (field, value) => {
        const cleaned = value.trim().toLowerCase();
        if (!cleaned) return;
        set((s) => {
          const current = s[field] ?? [];
          const next = current.some((v) => v.toLowerCase() === cleaned)
            ? current.filter((v) => v.toLowerCase() !== cleaned)
            : [...current, cleaned];
          return { [field]: next } as Partial<GuestState>;
        });
      },

      createMealPlan: (weekStartDate) => {
        const plan = emptyGuestPlan(weekStartDate);
        set((s) => ({ mealPlans: [...s.mealPlans, plan] }));
        return plan;
      },
      assignSlot: (planId, day, slot, recipe) =>
        set((s) => ({
          mealPlans: s.mealPlans.map((p) => {
            if (p.id !== planId) return p;
            const days = recipe
              ? (addItemToDays(p.days, day, slot, recipe) ?? normalizeMealPlan(p).days)
              : normalizeMealPlan(p).days.map((d) =>
                  d.day === day ? pruneDayPortions({ ...d, [slot]: [] }) : d
                );
            return { ...p, days, updatedAt: new Date().toISOString() };
          }),
        })),
      removeSlotItem: (planId, day, slot, recipeId) =>
        set((s) => ({
          mealPlans: s.mealPlans.map((p) =>
            p.id === planId
              ? {
                  ...p,
                  days: removeItemFromDays(p.days, day, slot, recipeId),
                  updatedAt: new Date().toISOString(),
                }
              : p
          ),
        })),
      setSlotPortions: (planId, day, slot, recipeId, portions) =>
        set((s) => ({
          mealPlans: s.mealPlans.map((p) =>
            p.id === planId
              ? {
                  ...p,
                  days: setPortionsInDays(p.days, day, slot, recipeId, portions),
                  updatedAt: new Date().toISOString(),
                }
              : p
          ),
        })),
      deleteMealPlan: (planId) =>
        set((s) => ({ mealPlans: s.mealPlans.filter((p) => p.id !== planId) })),
      recordMigratedPlan: (guestPlanId, serverPlanId, accountId) =>
        set((s) => ({
          migratedPlanIds: {
            ...s.migratedPlanIds,
            [migratedIdKey(accountId, guestPlanId)]: serverPlanId,
          },
        })),
      forgetMigratedPlan: (guestPlanId, accountId) =>
        set((s) => {
          const next = { ...s.migratedPlanIds };
          let changed = false;
          for (const key of Object.keys(next)) {
            const matches = accountId
              ? key === migratedIdKey(accountId, guestPlanId)
              : key === guestPlanId || key.endsWith(`:${guestPlanId}`);
            if (matches) {
              delete next[key];
              changed = true;
            }
          }
          return changed ? { migratedPlanIds: next } : s;
        }),

      addGroceryList: (list) => set((s) => ({ groceryLists: [...s.groceryLists, list] })),
      upsertGroceryList: (list) => {
        const existing = get().groceryLists.filter((l) => l.mealPlan === list.mealPlan);
        if (existing.length === 0) {
          set((s) => ({ groceryLists: [...s.groceryLists, list] }));
          return list.id;
        }
        const keep = existing[0]!;
        const updated: GroceryList = {
          ...list,
          id: keep.id,
          createdAt: keep.createdAt,
          updatedAt: new Date().toISOString(),
        };
        set((s) => ({
          groceryLists: [
            ...s.groceryLists.filter((l) => l.mealPlan !== list.mealPlan),
            updated,
          ],
        }));
        return keep.id;
      },
      updateGroceryItem: (listId, itemId, patch) => {
        // A negative/zero quantity is never a valid grocery amount.
        if (
          patch.quantity !== undefined &&
          (!Number.isFinite(patch.quantity) || patch.quantity <= 0)
        ) {
          return;
        }
        set((s) => ({
          groceryLists: s.groceryLists.map((l) =>
            l.id === listId
              ? {
                  ...l,
                  items: l.items.map((it) => {
                    if (it._id !== itemId) return it;
                    if (patch.portions === undefined) return { ...it, ...patch };
                    // Scale quantity from per-portion amounts, mirroring
                    // the server PATCH portions behaviour.
                    const oldPortions = it.portions ?? 1;
                    const portionAmounts =
                      it.portionAmounts && it.portionAmounts.length > 0
                        ? it.portionAmounts
                        : it.quantity !== undefined
                          ? [{ quantity: it.quantity / oldPortions, unit: it.unit }]
                          : undefined;
                    const primary = [...(portionAmounts ?? [])].sort(
                      (a, b) => b.quantity - a.quantity
                    )[0];
                    return {
                      ...it,
                      ...patch,
                      portionAmounts,
                      quantity: primary ? primary.quantity * patch.portions : it.quantity,
                      unit: primary?.unit ?? it.unit,
                    };
                  }),
                }
              : l
          ),
        }));
      },
      addGroceryItem: (listId, item) => {
        if (
          item.quantity !== undefined &&
          (!Number.isFinite(item.quantity) || item.quantity <= 0)
        ) {
          return;
        }
        set((s) => ({
          groceryLists: s.groceryLists.map((l) =>
            l.id === listId ? { ...l, items: [...l.items, item] } : l
          ),
        }));
      },
      deleteGroceryList: (listId) =>
        set((s) => ({ groceryLists: s.groceryLists.filter((l) => l.id !== listId) })),
      setAllGroceryItemsChecked: (listId, checked) =>
        set((s) => ({
          groceryLists: s.groceryLists.map((l) =>
            l.id === listId
              ? { ...l, items: l.items.map((it) => ({ ...it, checked })) }
              : l
          ),
        })),
      transferCheckedToPantry: (listId) => {
        const state = get();
        const list = state.groceryLists.find((l) => l.id === listId);
        if (!list) return { count: 0 };
        const checked = list.items.filter((it) => it.checked);
        if (checked.length === 0) return { count: 0 };
        const now = new Date();
        const moved: PantryItem[] = checked.map((item) => {
          const days = SHELF_LIFE_DAYS[item.category] ?? 14;
          return {
            ingredient: item.ingredient,
            quantity: item.quantity ? String(item.quantity) : undefined,
            unit: item.unit,
            category: item.category,
            addedAt: now.toISOString(),
            expiresAt: new Date(now.getTime() + days * 24 * 60 * 60 * 1000).toISOString(),
          };
        });
        set((s) => ({
          pantry: [...s.pantry, ...moved],
          groceryLists: s.groceryLists.map((l) =>
            l.id === listId
              ? { ...l, items: l.items.filter((it) => !it.checked) }
              : l
          ),
        }));
        return { count: checked.length };
      },

      addRecipe: (input) => {
        const recipe = toGuestRecipe(input);
        set((s) => ({ recipes: [...s.recipes, recipe] }));
        return recipe;
      },
      updateRecipe: (id, input) => {
        const existing = get().recipes.find((r) => r.id === id);
        if (!existing) return null;
        const updated: Recipe = {
          ...existing,
          ...input,
          tags: input.tags ? normalizeTags(input.tags) : existing.tags,
          ingredients: input.ingredients ?? existing.ingredients,
          instructions: input.instructions ?? existing.instructions,
          totalTime:
            (input.prepTime ?? existing.prepTime) + (input.cookTime ?? existing.cookTime),
          updatedAt: new Date().toISOString(),
        };
        set((s) => ({
          // Editing the recipe may fix what blocked migration.
          migrationIssues: s.migrationIssues.filter((i) => i.recipeId !== id),
          recipes: s.recipes.map((r) => (r.id === id ? updated : r)),
          // Refresh the copies slotted into guest plans, or the planner
          // (and migration) keeps showing/uploading the stale recipe.
          mealPlans: s.mealPlans.map((p) => ({
            ...p,
            days: normalizeMealPlan(p).days.map((d) => {
              const next = { ...d };
              for (const slot of MEAL_SLOTS) {
                next[slot] = slotItems(d[slot]).map((item) =>
                  slotItemId(item) === id && typeof item === 'object' ? updated : item
                );
              }
              return next;
            }),
          })),
        }));
        return updated;
      },
      deleteRecipe: (id) =>
        set((s) => {
          // No local item needs the mapping once the recipe itself is
          // gone (any account scope, plus legacy unscoped).
          const next = { ...s.migratedRecipeIds };
          for (const key of Object.keys(next)) {
            if (key === id || key.endsWith(`:${id}`)) delete next[key];
          }
          return {
            migrationIssues: s.migrationIssues.filter((i) => i.recipeId !== id),
            recipes: s.recipes.filter((r) => r.id !== id),
            migratedRecipeIds: next,
            // Clean dangling plan slots: a slot still holding the
            // deleted guest recipe would wedge migration (its id can
            // never map) and show a recipe that no longer exists.
            mealPlans: s.mealPlans.map((p) => ({
              ...p,
              days: normalizeMealPlan(p).days.map((d) => {
                const nextDay = { ...d };
                for (const slot of MEAL_SLOTS) {
                  nextDay[slot] = slotItems(d[slot]).filter(
                    (item) => slotItemId(item) !== id
                  );
                }
                return pruneDayPortions(nextDay);
              }),
            })),
          };
        }),
      recordMigratedRecipe: (guestRecipeId, serverRecipeId, accountId) =>
        set((s) => ({
          migratedRecipeIds: {
            ...s.migratedRecipeIds,
            [migratedIdKey(accountId, guestRecipeId)]: serverRecipeId,
          },
        })),
      forgetMigratedRecipe: (guestRecipeId, accountId) =>
        set((s) => {
          const next = { ...s.migratedRecipeIds };
          let changed = false;
          for (const key of Object.keys(next)) {
            const matches = accountId
              ? key === migratedIdKey(accountId, guestRecipeId)
              : key === guestRecipeId || key.endsWith(`:${guestRecipeId}`);
            if (matches) {
              delete next[key];
              changed = true;
            }
          }
          return changed ? { migratedRecipeIds: next } : s;
        }),

      recordMigrationIssue: (issue) =>
        set((s) =>
          s.migrationIssues.some(
            (i) =>
              i.recipeId === issue.recipeId &&
              i.reason === issue.reason &&
              i.imageUrl === issue.imageUrl &&
              i.accountId === issue.accountId
          )
            ? s
            : {
                migrationIssues: [
                  ...s.migrationIssues,
                  {
                    ...issue,
                    id: newGuestId(),
                    createdAt: new Date().toISOString(),
                  },
                ],
              }
        ),

      clearAll: () =>
        set({
          householdSize: undefined,
          pantry: [],
          dietaryPreferences: [],
          cookingHistory: [],
          allergies: [],
          mealPlans: [],
          groceryLists: [],
          recipes: [],
          migratedPlanIds: {},
          migratedRecipeIds: {},
          migrationIssues: [],
        }),
    }),
    {
      name: 'mealmate.guest',
      // Old persisted plans hold one recipe (or null) per slot and no
      // drinks box; normalize to arrays as they are read back.
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<GuestState>;
        return {
          ...current,
          ...saved,
          mealPlans: (saved.mealPlans ?? []).map((plan) => normalizeMealPlan(plan)),
        };
      },
      partialize: (state) => ({
        householdSize: state.householdSize,
        pantry: state.pantry,
        dietaryPreferences: state.dietaryPreferences,
        cookingHistory: state.cookingHistory,
        allergies: state.allergies,
        mealPlans: state.mealPlans,
        groceryLists: state.groceryLists,
        recipes: state.recipes,
        migratedPlanIds: state.migratedPlanIds,
        migratedRecipeIds: state.migratedRecipeIds,
        migrationIssues: state.migrationIssues,
      }),
    }
  )
);

/** True when the guest has any local data worth migrating on sign-in. */
export function hasGuestData(state: Pick<GuestState, 'pantry' | 'mealPlans' | 'groceryLists' | 'recipes' | 'allergies' | 'dietaryPreferences' | 'cookingHistory'>): boolean {
  return (
    state.pantry.length > 0 ||
    state.mealPlans.length > 0 ||
    state.groceryLists.length > 0 ||
    state.recipes.length > 0 ||
    state.allergies.length > 0 ||
    state.dietaryPreferences.length > 0 ||
    state.cookingHistory.length > 0
  );
}
