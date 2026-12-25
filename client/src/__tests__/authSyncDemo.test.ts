import { describe, it, expect, beforeEach, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore, newGuestId } from '@/stores/guestStore';
import { migrateGuestData } from '@/lib/guestMigration';
import {
  flushOfflineGroceryQueue,
  getOfflineGroceryQueue,
  queueOfflineGroceryUpdate,
} from '@/lib/offlineSync';
import type { User } from '@/types';
import type { RecipeInput } from '@/hooks/useRecipes';

/**
 * End-to-end demonstration of the auth-sync story, in one narrative:
 *
 *   1. A guest builds data locally (pantry, recipe, plan, grocery list)
 *      with no account and no server calls.
 *   2. They sign in; migration uploads it, remaps guest ids to server
 *      ids, merges the pantry, and clears the guest store.
 *   3. Signed in, they edit a grocery item while offline; the edit is
 *      queued locally, a flush attempt while still offline keeps it,
 *      and reconnecting replays it to the server exactly once.
 *   4. A queued edit belongs to its account: signing in as someone
 *      else does not flush (or lose) the first account's edit.
 *
 * The server is mocked at the api boundary; the guest store, migration
 * and offline queue under test are the real implementations. Focused
 * unit coverage lives in guestMigration.test.ts / offlineSync.test.tsx.
 */

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const mockedGet = api.get as unknown as ReturnType<typeof vi.fn>;
const mockedPost = api.post as unknown as ReturnType<typeof vi.fn>;
const mockedPatch = api.patch as unknown as ReturnType<typeof vi.fn>;

const user: User = {
  id: 'u1',
  name: 'Demo User',
  email: 'demo@example.com',
  role: 'user',
  pantry: [{ ingredient: 'Tomato', quantity: '2', unit: 'pcs', category: 'produce' }],
  dietaryPreferences: [],
  allergies: [],
};

const soupInput: RecipeInput = {
  title: 'Guest Soup',
  description: 'A guest soup',
  cuisine: 'italian',
  tags: ['quick'],
  difficulty: 'easy',
  prepTime: 5,
  cookTime: 20,
  servings: 2,
  imageUrl: 'https://example.com/soup.jpg',
  ingredients: [{ name: 'Tomato', quantity: 3, unit: 'pcs' }],
  instructions: ['Blend.', 'Simmer.'],
  nutrition: { calories: 120 },
};

describe('auth sync demo: guest -> sign-in -> offline -> reconnect', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    useGuestStore.getState().clearAll();
    useAuthStore.setState({ user: null, authedAt: null });
  });

  it('migrates guest data on sign-in, then queues and replays an offline edit', async () => {
    // 1. Guest phase: everything is local, nothing hits the server.
    const guest = useGuestStore.getState();
    guest.addPantryItem({ ingredient: 'tomato', quantity: '3', unit: 'pcs', category: 'produce' });
    const recipe = guest.addRecipe(soupInput);
    const plan = guest.createMealPlan('2026-11-23');
    guest.assignSlot(plan.id, 'Monday', 'lunch', recipe);
    const now = new Date().toISOString();
    guest.addGroceryList({
      id: newGuestId(),
      user: 'guest',
      mealPlan: plan.id,
      items: [
        { _id: 'i1', ingredient: 'milk', quantity: 1, unit: 'l', category: 'dairy', checked: false },
      ],
      createdAt: now,
      updatedAt: now,
    });
    expect(mockedPost).not.toHaveBeenCalled();
    expect(mockedPatch).not.toHaveBeenCalled();

    // 2. Sign-in: session exists, migration uploads and remaps ids.
    useAuthStore.setState({ user, authedAt: Date.now() });
    mockedGet.mockResolvedValue({ data: { user } });
    mockedPost.mockImplementation(async (url: string) => {
      if (url === '/recipes') return { data: { recipe: { id: 'server-recipe-1' } } };
      if (url === '/mealplans') return { data: { plan: { id: 'server-plan-1' } } };
      if (url === '/grocery/generate') return { data: { list: { id: 'server-list-1' } } };
      throw new Error(`unexpected POST ${url}`);
    });
    mockedPatch.mockResolvedValue({
      data: {
        user: {
          ...user,
          pantry: [{ ingredient: 'Tomato', quantity: '5', unit: 'pcs', category: 'produce' }],
        },
      },
    });

    const result = await migrateGuestData(new QueryClient());
    expect(result.failures).toEqual([]);
    expect(result.recipesMigrated).toBe(1);
    expect(result.plansMigrated).toBe(1);
    expect(result.listsRegenerated).toBe(1);
    // Guest store cleared only after everything landed on the server.
    expect(useGuestStore.getState().pantry).toEqual([]);
    expect(useGuestStore.getState().recipes).toEqual([]);
    expect(useGuestStore.getState().mealPlans).toEqual([]);
    expect(useGuestStore.getState().groceryLists).toEqual([]);
    // Pantry merged (account 2 + guest 3 = 5), not overwritten.
    expect(mockedPatch).toHaveBeenCalledWith(
      '/auth/me',
      expect.objectContaining({
        pantry: expect.arrayContaining([
          expect.objectContaining({ ingredient: 'Tomato', quantity: '5' }),
        ]),
      })
    );

    // 3. Offline edit while signed in: queued, survives a failed
    //    flush (still offline), replays once on reconnect.
    queueOfflineGroceryUpdate('server-list-1', 'i1', { checked: true });
    expect(getOfflineGroceryQueue()).toHaveLength(1);
    expect(getOfflineGroceryQueue()[0]?.userId).toBe('u1');

    mockedPatch.mockReset();
    mockedPatch.mockRejectedValue(new Error('Network Error'));
    expect(await flushOfflineGroceryQueue()).toBe(0);
    expect(getOfflineGroceryQueue()).toHaveLength(1); // kept for retry

    mockedPatch.mockReset();
    mockedPatch.mockResolvedValue({ data: {} });
    expect(await flushOfflineGroceryQueue()).toBe(1);
    expect(mockedPatch).toHaveBeenCalledTimes(1);
    expect(mockedPatch).toHaveBeenCalledWith('/grocery/server-list-1/items', {
      itemId: 'i1',
      checked: true,
    });
    expect(getOfflineGroceryQueue()).toHaveLength(0);
  });

  it("another account signing in neither flushes nor loses the first account's queued edit", async () => {
    useAuthStore.setState({ user, authedAt: Date.now() });
    queueOfflineGroceryUpdate('list-1', 'item-1', { checked: true });

    // Account switch before reconnecting.
    useAuthStore.setState({
      user: { ...user, id: 'u2', email: 'other@example.com' },
      authedAt: Date.now(),
    });
    mockedPatch.mockResolvedValue({ data: {} });
    expect(await flushOfflineGroceryQueue()).toBe(0);
    expect(mockedPatch).not.toHaveBeenCalled();
    expect(getOfflineGroceryQueue()).toHaveLength(1);

    // The original account returns: its edit finally syncs.
    useAuthStore.setState({ user, authedAt: Date.now() });
    expect(await flushOfflineGroceryQueue()).toBe(1);
    expect(getOfflineGroceryQueue()).toHaveLength(0);
  });
});
