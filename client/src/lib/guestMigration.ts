import type { QueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore, isGuestId, migratedIdKey } from '@/stores/guestStore';
import { isAccountStillCurrent } from '@/lib/accountScope';
import { profilePrecondition } from '@/hooks/useProfile';
import { getGuestFavorites, setGuestFavorites } from '@/lib/favorites';
import type { MealPlan, Recipe, User } from '@/types';
import type { RecipeInput } from '@/hooks/useRecipes';

/**
 * Migrate local guest data to the signed-in account, then remove the items
 * that were actually migrated from the guest store. Best-effort per item:
 * one failure never blocks the rest or breaks sign-in. Only migrated items
 * are removed — a failed item stays in the browser so a later sign-in can
 * retry it, and if the session is not actually working (the check below
 * fails) nothing is touched at all. The old behaviour cleared everything
 * even when every call failed, which wiped a guest's data on a broken
 * sign-in.
 *
 * Order matters: recipes first (plans reference them by id), then plans
 * (grocery lists are regenerated from the migrated plans), pantry last
 * (it is a merge, not a replace). Grocery lists have no direct create
 * endpoint, so they are regenerated from their migrated plan — manual
 * check-state on a guest list does not carry over.
 *
 * A plan is only posted when every guest recipe in its slots migrated
 * successfully: a failed recipe upload would otherwise leave that slot
 * `null` on the server plan while the guest plan is deleted, which no
 * later retry can repair. A kept plan keeps its recipes too, so the retry
 * can re-post the whole plan. A migrated plan's server id is recorded
 * durably in the guest store, so a grocery list whose regeneration failed
 * can still be linked to its server plan on a later run, after the guest
 * plan itself is gone. Likewise a migrated recipe's server id is recorded
 * durably: a recipe kept because its plan was kept stays in the store for
 * a later retry, and the retry reuses its server id instead of uploading
 * it again and creating a second server copy.
 */

export interface GuestMigrationResult {
  pantryMerged: number;
  recipesMigrated: number;
  recipesFailed: number;
  plansMigrated: number;
  plansFailed: number;
  listsRegenerated: number;
  listsFailed: number;
}

const EMPTY_RESULT: GuestMigrationResult = {
  pantryMerged: 0,
  recipesMigrated: 0,
  recipesFailed: 0,
  plansMigrated: 0,
  plansFailed: 0,
  listsRegenerated: 0,
  listsFailed: 0,
};

let migrationInFlight: Promise<GuestMigrationResult> | null = null;
let migrationInFlightUserId: string | undefined;

function recipeToInput(recipe: Recipe): RecipeInput {
  return {
    title: recipe.title,
    description: recipe.description,
    cuisine: recipe.cuisine,
    tags: recipe.tags ?? [],
    difficulty: recipe.difficulty,
    prepTime: recipe.prepTime,
    cookTime: recipe.cookTime,
    servings: recipe.servings,
    imageUrl: recipe.imageUrl,
    ingredients: recipe.ingredients,
    instructions: recipe.instructions,
    nutrition: recipe.nutrition,
  };
}

/**
 * The server only accepts https image URLs. An http:// guest image is
 * upgraded to https:// (same host/path); anything else unusable
 * (missing, relative, data:, javascript:) returns null — such a recipe
 * can never migrate, so it is skipped-with-record below instead of
 * failing every sign-in forever.
 */
export function normalizeGuestImageUrl(imageUrl: string | undefined): string | null {
  if (!imageUrl?.trim()) return null;
  try {
    const url = new URL(imageUrl.trim());
    if (url.protocol === 'http:') url.protocol = 'https:';
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function serverIdOf(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as { id?: unknown; _id?: unknown };
  const id = v.id ?? v._id;
  return id ? String(id) : null;
}

function slotRecipeId(
  value: unknown,
  recipeIdMap: Map<string, string>
): string | null {
  if (!value || typeof value === 'string') return null;
  const recipe = value as Recipe;
  if (!recipe.id) return null;
  // Guest recipes map to their new server id; server recipes pass through.
  if (isGuestId(recipe.id)) return recipeIdMap.get(recipe.id) ?? null;
  return recipe.id;
}

/**
 * Guest recipe ids slotted into this plan that have no migrated server id
 * (their upload failed, or they are no longer in the guest store). Posting
 * the plan anyway would write `null` into those slots permanently.
 */
function unmigratedGuestRecipeIds(
  plan: MealPlan,
  recipeIdMap: Map<string, string>
): string[] {
  const missing: string[] = [];
  for (const d of plan.days) {
    for (const slot of [d.breakfast, d.lunch, d.dinner]) {
      if (slot && typeof slot === 'object') {
        const recipe = slot as Recipe;
        if (isGuestId(recipe.id) && !recipeIdMap.has(recipe.id)) {
          missing.push(recipe.id);
        }
      }
    }
  }
  return missing;
}

/** Guest recipe ids slotted into this plan (migrated or not). */
function slottedGuestRecipeIds(plan: MealPlan): string[] {
  const ids: string[] = [];
  for (const d of plan.days) {
    for (const slot of [d.breakfast, d.lunch, d.dinner]) {
      if (slot && typeof slot === 'object') {
        const recipe = slot as Recipe;
        if (isGuestId(recipe.id)) ids.push(recipe.id);
      }
    }
  }
  return ids;
}

type PlanDaysPayload = Array<{
  day: string;
  breakfast: string | null;
  lunch: string | null;
  dinner: string | null;
  snacks: string[];
}>;

function existingSlotId(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === 'string') return value;
  return serverIdOf(value);
}

/**
 * Same-week plan already on the account (POST /mealplans 409): merge the
 * guest slots into the existing week instead of silently dropping the
 * guest plan. Empty slots take the guest recipe; a slot already holding
 * a different recipe keeps the account's recipe and the conflict is
 * recorded. Returns the existing plan's server id, or null if no
 * same-week plan could be found.
 */
async function mergePlanIntoExistingWeek(
  weekStartDate: string,
  days: PlanDaysPayload,
  failures: string[],
  stillCurrent: () => boolean = () => true
): Promise<string | null> {
  const week = weekStartDate.slice(0, 10);
  let existing: MealPlan | undefined;
  for (let page = 1; page <= 20 && !existing; page += 1) {
    const { data } = await api.get<{
      items: MealPlan[];
      totalPages?: number;
    }>(page === 1 ? '/mealplans' : `/mealplans?page=${page}`);
    const items = data.items ?? [];
    existing = items.find((pl) => String(pl.weekStartDate).slice(0, 10) === week);
    if (items.length === 0 || page >= (data.totalPages ?? 1)) break;
  }
  if (!existing) return null;
  const existingId = serverIdOf(existing);
  if (!existingId) return null;
  for (const day of days) {
    const existingDay = existing.days?.find((d) => d.day === day.day);
    for (const slot of ['breakfast', 'lunch', 'dinner'] as const) {
      const guestRecipeId = day[slot];
      if (!guestRecipeId) continue;
      const currentId = existingSlotId(existingDay?.[slot]);
      if (currentId === guestRecipeId) continue;
      if (currentId) {
        failures.push(
          `meal plan ${week} ${day.day} ${slot}: account already has a recipe there, guest slot not merged`
        );
        continue;
      }
      if (!stillCurrent()) return null;
      await api.post(`/mealplans/${existingId}/assign`, {
        day: day.day,
        slot,
        recipeId: guestRecipeId,
      });
      if (!stillCurrent()) return null;
    }
  }
  return existingId;
}

async function migrateOnce(qc?: QueryClient): Promise<GuestMigrationResult> {
  const guest = useGuestStore.getState();
  const user = useAuthStore.getState().user;
  if (!user) return { ...EMPTY_RESULT };
  const guestFavorites = getGuestFavorites();
  if (
    guest.pantry.length === 0 &&
    guest.recipes.length === 0 &&
    guest.mealPlans.length === 0 &&
    guest.groceryLists.length === 0 &&
    guest.allergies.length === 0 &&
    guest.dietaryPreferences.length === 0 &&
    guest.cookingHistory.length === 0 &&
    guestFavorites.length === 0
  ) {
    return { ...EMPTY_RESULT };
  }

  // Verify the session is real before touching any guest data. The local
  // user can be stale (e.g. set by a login whose cookie the browser never
  // stored), and every migration call would then 401 — clearing anything
  // would destroy guest data with nothing migrated. A failed check aborts
  // the run and leaves everything intact for a later sign-in.
  // Pinned to the starting account for the whole run: if the account
  // changes mid-flight (another tab, sign-out/in), the run aborts and
  // retains everything not yet confirmed migrated, instead of writing
  // this guest data into the new cookie account.
  const accountId = user.id;
  const stillCurrent = () =>
    isAccountStillCurrent(accountId, useAuthStore.getState().user?.id);
  if (!stillCurrent()) return { ...EMPTY_RESULT };
  let sessionUser = user;
  try {
    const res = await api.get<{ user: User }>('/auth/me');
    if (res?.data?.user) {
      if (res.data.user.id !== accountId || !stillCurrent()) {
        console.warn(
          '[guest migration] session belongs to a different account, leaving guest data intact'
        );
        return { ...EMPTY_RESULT };
      }
      sessionUser = res.data.user;
    }
  } catch (err) {
    console.warn(
      '[guest migration] no working session, leaving guest data intact:',
      err instanceof Error ? err.message : err
    );
    return { ...EMPTY_RESULT };
  }

  const result: GuestMigrationResult = { ...EMPTY_RESULT };
  const failures: string[] = [];
  // Ids of the items that were actually migrated — only these are removed
  // from the guest store at the end.
  const migratedRecipeIds: string[] = [];
  const migratedPlanIds: string[] = [];
  const regeneratedListIds: string[] = [];
  let pantryMerged = false;
  let allergiesMigrated = false;
  let dietaryMigrated = false;
  const skippedRecipeIds: string[] = [];
  const regeneratedPlanGuestIds: string[] = [];
  // Snapshots for snapshot-safe cleanup: items added to the guest store
  // while migration runs were not migrated and must not be wiped.
  const snapshotPantry = [...guest.pantry];
  const snapshotAllergies = [...guest.allergies];
  const snapshotDietary = [...guest.dietaryPreferences];

  const cleanupConfirmed = () => {
    const keptPlanRecipeIds = new Set<string>();
    for (const plan of guest.mealPlans) {
      if (migratedPlanIds.includes(plan.id)) continue;
      for (const id of slottedGuestRecipeIds(plan)) keptPlanRecipeIds.add(id);
    }
    const store = useGuestStore.getState();
    for (const id of skippedRecipeIds) store.deleteRecipe(id);
    for (const id of migratedRecipeIds) {
      if (!keptPlanRecipeIds.has(id)) store.deleteRecipe(id);
    }
    for (const id of migratedPlanIds) store.deleteMealPlan(id);
    if (pantryMerged) {
      // Remove only the snapshot items (multiset match), keeping any
      // pantry items added while migration was running.
      const toRemove = snapshotPantry.map((item) => JSON.stringify(item));
      useGuestStore.setState((state) => ({
        pantry: state.pantry.filter((item) => {
          const idx = toRemove.indexOf(JSON.stringify(item));
          if (idx === -1) return true;
          toRemove.splice(idx, 1);
          return false;
        }),
      }));
    }
    if (allergiesMigrated) {
      const snap = new Set(snapshotAllergies.map((a) => a.toLowerCase().trim()));
      useGuestStore.setState((state) => ({
        allergies: state.allergies.filter(
          (a) => !snap.has(a.toLowerCase().trim())
        ),
      }));
    }
    if (dietaryMigrated) {
      const snap = new Set(snapshotDietary.map((a) => a.toLowerCase().trim()));
      useGuestStore.setState((state) => ({
        dietaryPreferences: state.dietaryPreferences.filter(
          (a) => !snap.has(a.toLowerCase().trim())
        ),
      }));
    }
    for (const id of regeneratedListIds) store.deleteGroceryList(id);
    for (const guestPlanId of new Set(regeneratedPlanGuestIds)) {
      if (
        !useGuestStore.getState().groceryLists.some((l) => l.mealPlan === guestPlanId)
      ) {
        useGuestStore.getState().forgetMigratedPlan(guestPlanId, accountId);
      }
    }
    if (failures.length > 0) {
      console.warn('[guest migration] some items could not be migrated:', failures);
    }
    if (qc) {
      void qc.invalidateQueries({ queryKey: ['recipes'] });
      void qc.invalidateQueries({ queryKey: ['mealplans'] });
      void qc.invalidateQueries({ queryKey: ['grocery'] });
      void qc.invalidateQueries({ queryKey: ['me'] });
    }
  };
  const abortIfSwitched = (): boolean => {
    if (stillCurrent()) return false;
    cleanupConfirmed();
    return true;
  };

  // 0. Allergies: merge the guest's saved allergies into the account's
  // (union, deduped case-insensitively) without wiping the account's
  // existing ones — PATCH replaces the field, so the merge must happen
  // here. Uses the allergies from the session check above, so no extra
  // fetch is needed. Cleared from the guest store only if the PATCH
  // succeeds, so a failure is retried on a later sign-in.
  if (guest.allergies.length > 0) {
    try {
      const current = sessionUser.allergies ?? [];
      const seen = new Set(current.map((a) => a.toLowerCase().trim()));
      const merged = [...current];
      for (const allergy of guest.allergies) {
        const key = allergy.toLowerCase().trim();
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(allergy);
        }
      }
      if (abortIfSwitched()) return result;
      const { data } = await api.patch<{ user: User }>('/auth/me', {
        allergies: merged,
        ...profilePrecondition(sessionUser),
      });
      if (data.user.id !== accountId || abortIfSwitched()) return result;
      useAuthStore.getState().setUser(data.user);
      sessionUser = data.user;
      allergiesMigrated = true;
    } catch (err) {
      failures.push(`allergies: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }

  // 0b. Dietary preferences: same union merge as allergies. These were
  // previously never migrated and stayed stranded in the guest store.
  if (guest.dietaryPreferences.length > 0) {
    try {
      const current = sessionUser.dietaryPreferences ?? [];
      const seen = new Set(current.map((a) => a.toLowerCase().trim()));
      const merged = [...current];
      for (const pref of guest.dietaryPreferences) {
        const key = pref.toLowerCase().trim();
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(pref);
        }
      }
      if (abortIfSwitched()) return result;
      const { data } = await api.patch<{ user: User }>('/auth/me', {
        dietaryPreferences: merged,
        ...profilePrecondition(sessionUser),
      });
      if (data.user.id !== accountId || abortIfSwitched()) return result;
      useAuthStore.getState().setUser(data.user);
      sessionUser = data.user;
      dietaryMigrated = true;
    } catch (err) {
      failures.push(
        `dietary preferences: ${err instanceof Error ? err.message : 'failed'}`
      );
    }
  }

  // 1. Recipes first — plans reference them by id. A recipe that already
  // migrated on an earlier run (its plan was kept, so the recipe was kept
  // too) is NOT re-uploaded: its server id is reused from the durable
  // map in the guest store, so the retry creates no second server copy.
  const recipeIdMap = new Map<string, string>();
  for (const recipe of guest.recipes) {
    const existingServerId = guest.migratedRecipeIds[migratedIdKey(accountId, recipe.id)];
    if (existingServerId) {
      recipeIdMap.set(recipe.id, existingServerId);
      result.recipesMigrated += 1;
      migratedRecipeIds.push(recipe.id);
      continue;
    }
    const imageUrl = normalizeGuestImageUrl(recipe.imageUrl);
    if (!imageUrl) {
      // Deterministically unmigratable (server requires an https image):
      // skip-with-record and drop it (and its plan slots / favorite)
      // below, instead of retrying — and re-failing — on every sign-in.
      result.recipesFailed += 1;
      skippedRecipeIds.push(recipe.id);
      failures.push(
        `recipe "${recipe.title}": skipped, image URL is not a usable https URL (${recipe.imageUrl ?? 'missing'})`
      );
      continue;
    }
    try {
      if (abortIfSwitched()) return result;
      const { data } = await api.post<{
        recipe?: Recipe;
        duplicate?: boolean;
        existingRecipe?: Recipe & { _id?: string };
      }>('/recipes', { ...recipeToInput(recipe), imageUrl });
      // A duplicate title returns { duplicate, existingRecipe } with NO
      // recipe field: map the guest recipe onto the existing server
      // recipe instead of reading data.recipe.id (which threw, kept the
      // guest recipe, and created another suggestion on every retry).
      // Switched mid-flight: the recipe may have been created under
      // the other account. Do not record its id for this account and
      // do not drop the guest recipe.
      if (abortIfSwitched()) return result;
      const serverId = serverIdOf(data.recipe) ?? serverIdOf(data.existingRecipe);
      if (!serverId) {
        throw new Error('server returned no recipe id');
      }
      recipeIdMap.set(recipe.id, serverId);
      // Durable: if this recipe's plan is kept below, the recipe stays
      // too, and the retry needs this server id without re-uploading.
      useGuestStore.getState().recordMigratedRecipe(recipe.id, serverId, accountId);
      result.recipesMigrated += 1;
      migratedRecipeIds.push(recipe.id);
    } catch (err) {
      result.recipesFailed += 1;
      failures.push(`recipe "${recipe.title}": ${err instanceof Error ? err.message : 'failed'}`);
    }
  }

  // 2. Meal plans, with slots remapped through the migrated recipe ids.
  // A plan whose guest recipe failed to upload is NOT posted: its slot
  // would be `null` on the server plan while the guest plan is deleted,
  // which no later retry could repair. The plan (and its recipes) stay
  // for a later run instead.
  // Skipped (unusable-image) recipes: clear their slots so the plan can
  // still migrate without them instead of being kept forever.
  if (skippedRecipeIds.length > 0) {
    const skipped = new Set(skippedRecipeIds);
    for (const plan of guest.mealPlans) {
      for (const d of plan.days) {
        for (const slot of ['breakfast', 'lunch', 'dinner'] as const) {
          const value = d[slot];
          if (value && typeof value === 'object' && skipped.has((value as Recipe).id)) {
            useGuestStore.getState().assignSlot(plan.id, d.day, slot, null);
            d[slot] = null;
          }
        }
      }
    }
  }

  // Dangling slotted ids must not wedge migration forever: a slot whose
  // guest recipe is no longer in the store (deleted before slot cleanup
  // existed) and has no account-scoped migrated id can never map, so
  // clear the slot and migrate the rest of the plan. A slot whose
  // recipe exists but failed to upload still keeps the plan for retry.
  {
    const guestRecipeIds = new Set(guest.recipes.map((r) => r.id));
    for (const plan of guest.mealPlans) {
      for (const d of plan.days) {
        for (const slot of ['breakfast', 'lunch', 'dinner'] as const) {
          const value = d[slot];
          if (!value || typeof value !== 'object') continue;
          const slotId = (value as Recipe).id;
          if (!isGuestId(slotId) || recipeIdMap.has(slotId)) continue;
          const scoped = guest.migratedRecipeIds[migratedIdKey(accountId, slotId)];
          if (scoped) {
            recipeIdMap.set(slotId, scoped);
          } else if (!guestRecipeIds.has(slotId)) {
            useGuestStore.getState().assignSlot(plan.id, d.day, slot, null);
            d[slot] = null;
            failures.push(
              `meal plan ${plan.weekStartDate} ${d.day} ${slot}: guest recipe ${slotId} no longer exists, slot cleared`
            );
          }
        }
      }
    }
  }

  const planIdMap = new Map<string, string>();
  for (const plan of guest.mealPlans) {
    const missing = unmigratedGuestRecipeIds(plan, recipeIdMap);
    if (missing.length > 0) {
      result.plansFailed += 1;
      failures.push(
        `meal plan ${plan.weekStartDate}: ${missing.length} recipe(s) did not migrate, keeping the plan for retry`
      );
      continue;
    }
    try {
      if (abortIfSwitched()) return result;
      const days = plan.days.map((d) => ({
        day: d.day,
        breakfast: slotRecipeId(d.breakfast, recipeIdMap),
        lunch: slotRecipeId(d.lunch, recipeIdMap),
        dinner: slotRecipeId(d.dinner, recipeIdMap),
        snacks: [],
      }));
      const { data } = await api.post<{ plan: MealPlan }>('/mealplans', {
        weekStartDate: plan.weekStartDate,
        name: plan.name,
        notes: plan.notes,
        days,
      });
      if (abortIfSwitched()) return result;
      const serverId = data.plan.id ?? (data.plan as unknown as { _id?: string })._id;
      if (serverId) {
        planIdMap.set(plan.id, String(serverId));
        // Durable: a grocery list whose regeneration fails below still
        // needs this server plan id on a later run, after this guest
        // plan is deleted.
        useGuestStore.getState().recordMigratedPlan(plan.id, String(serverId), accountId);
      }
      result.plansMigrated += 1;
      migratedPlanIds.push(plan.id);
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      let mergedId: string | null = null;
      if (status === 409) {
        // A plan for this week already exists on the account: merge the
        // guest slots into it rather than failing silently every sign-in.
        try {
          const days = plan.days.map((d) => ({
            day: d.day,
            breakfast: slotRecipeId(d.breakfast, recipeIdMap),
            lunch: slotRecipeId(d.lunch, recipeIdMap),
            dinner: slotRecipeId(d.dinner, recipeIdMap),
            snacks: [] as string[],
          }));
          mergedId = await mergePlanIntoExistingWeek(plan.weekStartDate, days, failures, stillCurrent);
        } catch (mergeErr) {
          failures.push(
            `meal plan ${plan.weekStartDate} merge: ${mergeErr instanceof Error ? mergeErr.message : 'failed'}`
          );
        }
      }
      if (mergedId && abortIfSwitched()) return result;
      if (mergedId) {
        planIdMap.set(plan.id, mergedId);
        useGuestStore.getState().recordMigratedPlan(plan.id, mergedId, accountId);
        result.plansMigrated += 1;
        migratedPlanIds.push(plan.id);
      } else {
        result.plansFailed += 1;
        failures.push(`meal plan ${plan.weekStartDate}: ${err instanceof Error ? err.message : 'failed'}`);
      }
    }
  }

  // 3. Pantry: merge guest items into the account pantry, deduped by name.
  // Uses the pantry from the session check above, not the possibly stale
  // local user, so items already on the account are not re-posted.
  if (guest.pantry.length > 0) {
    try {
      const current = sessionUser.pantry ?? [];
      const seen = new Set(current.map((p) => p.ingredient.toLowerCase().trim()));
      const additions = guest.pantry.filter((item) => {
        const name = item.ingredient.toLowerCase().trim();
        if (seen.has(name)) return false;
        seen.add(name);
        return true;
      });
      if (additions.length > 0) {
        if (abortIfSwitched()) return result;
        const { data } = await api.patch<{ user: User }>('/auth/me', {
          pantry: [...current, ...additions],
          ...profilePrecondition(sessionUser),
        });
        if (data.user.id !== accountId || abortIfSwitched()) return result;
        useAuthStore.getState().setUser(data.user);
        sessionUser = data.user;
        result.pantryMerged = additions.length;
      }
      // The merge succeeded (or there was nothing new to add): every guest
      // pantry item is now on the account, so the local copy can go.
      pantryMerged = true;
    } catch (err) {
      failures.push(`pantry: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }

  // 4. Grocery lists: regenerate from the migrated plan (no direct create
  // endpoint exists). Lists with no migrated plan are skipped. A list whose
  // plan was migrated on an earlier run resolves through the durable
  // migrated-plan map in the guest store, not just this run's in-memory
  // map — otherwise a list left behind by a failed regeneration could
  // never be linked to its server plan again.
  for (const list of guest.groceryLists) {
    const newPlanId = list.mealPlan
      ? planIdMap.get(list.mealPlan) ?? guest.migratedPlanIds[migratedIdKey(accountId, list.mealPlan)]
      : undefined;
    if (!newPlanId) {
      result.listsFailed += 1;
      failures.push(`grocery list ${list.id}: its meal plan was not migrated`);
      continue;
    }
    try {
      if (abortIfSwitched()) return result;
      await api.post('/grocery/generate', { mealPlanId: newPlanId, usePantry: true });
      if (abortIfSwitched()) return result;
      result.listsRegenerated += 1;
      regeneratedListIds.push(list.id);
      regeneratedPlanGuestIds.push(list.mealPlan);
    } catch (err) {
      result.listsFailed += 1;
      failures.push(`grocery list ${list.id}: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }

  // 4b. Cooking history: append to the account history with guest recipe
  // ids remapped to their server ids (previously guest history was
  // orphaned). Entries whose guest recipe failed to migrate stay local
  // for retry; entries for skipped recipes are dropped with a record.
  // The merged history is trimmed to the newest 500, never rejected.
  if (guest.cookingHistory.length > 0) {
    const skipped = new Set(skippedRecipeIds);
    const remainingHistory: typeof guest.cookingHistory = [];
    const additions: typeof guest.cookingHistory = [];
    for (const entry of guest.cookingHistory) {
      if (isGuestId(entry.recipeId)) {
        const mapped = recipeIdMap.get(entry.recipeId);
        if (mapped) additions.push({ ...entry, recipeId: mapped });
        else if (skipped.has(entry.recipeId)) {
          failures.push(
            `cooking history "${entry.recipeTitle}": dropped, its recipe was skipped`
          );
        } else remainingHistory.push(entry);
      } else {
        additions.push(entry);
      }
    }
    // Snapshot-safe history cleanup: remove only snapshot entries that
    // migrated/were dropped, keeping entries added during the run.
    const pruneSnapshotHistory = () => {
      const keep = remainingHistory.map((e) => JSON.stringify(e));
      const snapshot = guest.cookingHistory.map((e) => JSON.stringify(e));
      const toRemove = snapshot.filter((entry) => {
        const idx = keep.indexOf(entry);
        if (idx === -1) return true;
        keep.splice(idx, 1);
        return false;
      });
      useGuestStore.setState((state) => ({
        cookingHistory: state.cookingHistory.filter((e) => {
          const idx = toRemove.indexOf(JSON.stringify(e));
          if (idx === -1) return true;
          toRemove.splice(idx, 1);
          return false;
        }),
      }));
    };
    if (additions.length > 0) {
      try {
        const current = sessionUser.cookingHistory ?? [];
        const keyOf = (e: (typeof additions)[number]) =>
          `${e.recipeId}|${e.cookedAt}|${e.recipeTitle}`;
        const seen = new Set(current.map(keyOf));
        const merged = [...current];
        for (const entry of additions) {
          if (!seen.has(keyOf(entry))) {
            seen.add(keyOf(entry));
            merged.push(entry);
          }
        }
        if (abortIfSwitched()) return result;
        const { data } = await api.patch<{ user: User }>('/auth/me', {
          cookingHistory: merged.slice(-500),
          ...profilePrecondition(sessionUser),
        });
        if (data.user.id !== accountId || abortIfSwitched()) return result;
        useAuthStore.getState().setUser(data.user);
        sessionUser = data.user;
        pruneSnapshotHistory();
      } catch (err) {
        failures.push(
          `cooking history: ${err instanceof Error ? err.message : 'failed'}`
        );
      }
    } else if (remainingHistory.length !== guest.cookingHistory.length) {
      pruneSnapshotHistory();
    }
  }

  // 5. Favorite recipes: save each into the account. Guest recipes
  // remap through the migrated id map; a favorite whose guest recipe
  // did not migrate stays local for a later retry. A 404 means the
  // recipe is gone — the dangling id is dropped. Only ids the server
  // accepted (or confirmed gone) leave the local list.
  if (guestFavorites.length > 0) {
    const remaining: string[] = [];
    for (const favoriteId of guestFavorites) {
      const serverId = isGuestId(favoriteId)
        ? recipeIdMap.get(favoriteId)
        : favoriteId;
      if (!serverId) {
        // A skipped recipe will never migrate: drop its favorite too.
        if (!skippedRecipeIds.includes(favoriteId)) remaining.push(favoriteId);
        continue;
      }
      try {
        if (abortIfSwitched()) return result;
        const { data } = await api.post<{ favoriteRecipes: string[] }>(
          `/recipes/${serverId}/favorite`
        );
        if (abortIfSwitched()) return result;
        const latest = useAuthStore.getState().user;
        if (latest && latest.id === accountId) {
          useAuthStore
            .getState()
            .setUser({ ...latest, favoriteRecipes: data.favoriteRecipes });
        }
      } catch (err) {
        const status = (err as { response?: { status?: number } })?.response
          ?.status;
        if (status !== 404) {
          // Keep the mapped server id: guest cleanup removes the guest
          // recipe and its id mapping, so retrying with the guest id
          // could never resolve again.
          remaining.push(serverId);
          failures.push(
            `favorite ${favoriteId}: ${err instanceof Error ? err.message : 'failed'}`
          );
        }
      }
    }
    // Snapshot-safe: favorites added while migration ran stay local.
    const addedDuringRun = getGuestFavorites().filter(
      (id) => !guestFavorites.includes(id)
    );
    setGuestFavorites([...remaining, ...addedDuringRun]);
  }

  // Remove ONLY the items confirmed migrated (cleanupConfirmed, above).
  // Failed items stay for a later sign-in; items added during the run
  // are not snapshot-wiped.
  cleanupConfirmed();
  return result;
}

/**
 * Migrate guest data to the signed-in account. Concurrent calls share one
 * in-flight run so a double trigger can't post the same items twice.
 */
export function migrateGuestData(qc?: QueryClient): Promise<GuestMigrationResult> {
  const userId = useAuthStore.getState().user?.id;
  if (migrationInFlight) {
    if (migrationInFlightUserId === userId) return migrationInFlight;
    // A run pinned to the previous account is still in flight: chain a
    // fresh run for the new account after it aborts/finishes, rather
    // than sharing (and misattributing) the old run.
    return migrationInFlight.then(
      () => migrateGuestData(qc),
      () => migrateGuestData(qc)
    );
  }
  migrationInFlightUserId = userId;
  migrationInFlight = migrateOnce(qc).finally(() => {
    migrationInFlight = null;
    migrationInFlightUserId = undefined;
  });
  return migrationInFlight;
}
