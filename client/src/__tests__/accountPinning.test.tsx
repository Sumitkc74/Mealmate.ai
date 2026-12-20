import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore, migratedIdKey } from '@/stores/guestStore';
import {
  flushOfflineGroceryQueue,
  getOfflineGroceryQueue,
  queueOfflineGroceryUpdate,
  cacheGroceryList,
  useNetworkStatus,
} from '@/lib/offlineSync';
import { migrateGuestData } from '@/lib/guestMigration';
import { useLogin } from '@/hooks/useAuth';
import { useUpdateProfile } from '@/hooks/useProfile';
import {
  useSetAllGroceryItemsChecked,
  useTransferToPantry,
  useDeleteGroceryList,
} from '@/hooks/useGrocery';
import { getCachedGroceryList } from '@/lib/offlineSync';
import type { GroceryList, User } from '@/types';
import type { RecipeInput } from '@/hooks/useRecipes';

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
const mockedDelete = api.delete as unknown as ReturnType<typeof vi.fn>;

function makeUser(id: string, extra: Partial<User> = {}): User {
  return {
    id,
    name: `User ${id}`,
    email: `${id}@example.com`,
    role: 'user',
    pantry: [],
    dietaryPreferences: [],
    allergies: [],
    ...extra,
  };
}

const soupInput: RecipeInput = {
  title: 'Guest Soup',
  description: 'A guest soup',
  cuisine: 'italian',
  tags: [],
  difficulty: 'easy',
  prepTime: 5,
  cookTime: 20,
  servings: 2,
  imageUrl: 'https://example.com/soup.jpg',
  ingredients: [{ name: 'Tomato', quantity: 3, unit: 'pcs' }],
  instructions: ['Blend.'],
  nutrition: { calories: 120 },
};

function wrapperWith(qc: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useAuthStore.setState({ user: makeUser('user-a'), scheduledDeletion: null, authedAt: null });
  useGuestStore.getState().clearAll();
});

describe('offline flush pinned to starting account', () => {
  it('aborts remaining entries and retains the in-flight one on switch', async () => {
    queueOfflineGroceryUpdate('list-1', 'item-1', { checked: true });
    queueOfflineGroceryUpdate('list-1', 'item-2', { checked: true });
    let release!: () => void;
    mockedPatch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ data: {} });
        })
    );
    const flushing = flushOfflineGroceryQueue();
    await waitFor(() => expect(mockedPatch).toHaveBeenCalledTimes(1));
    // Account switches while the first PATCH is in flight.
    useAuthStore.setState({ user: makeUser('user-b') });
    release();
    const synced = await flushing;
    // Nothing counted synced, nothing else sent, both entries retained
    // for user-a (the in-flight PATCH may have landed as user-b).
    expect(synced).toBe(0);
    expect(mockedPatch).toHaveBeenCalledTimes(1);
    expect(getOfflineGroceryQueue()).toHaveLength(2);
    // Back as user-a, both replay.
    useAuthStore.setState({ user: makeUser('user-a') });
    mockedPatch.mockResolvedValue({ data: {} });
    expect(await flushOfflineGroceryQueue()).toBe(2);
    expect(getOfflineGroceryQueue()).toHaveLength(0);
  });
});

describe('guest migration pinning and cleanup', () => {
  it('aborts and retains guest data when the account switches mid-run', async () => {
    const s = useGuestStore.getState();
    const recipe = s.addRecipe(soupInput);
    mockedGet.mockResolvedValue({ data: { user: makeUser('user-a') } });
    mockedPost.mockImplementation(async () => {
      // Switch lands while the recipe POST is in flight.
      useAuthStore.setState({ user: makeUser('user-b') });
      return { data: { recipe: { id: 'server-recipe-1' } } };
    });
    const result = await migrateGuestData();
    expect(result.recipesMigrated).toBe(0);
    // Guest recipe retained, no id recorded for either account.
    expect(useGuestStore.getState().recipes.map((r) => r.id)).toEqual([recipe.id]);
    expect(
      useGuestStore.getState().migratedRecipeIds[migratedIdKey('user-a', recipe.id)]
    ).toBeUndefined();
    expect(
      useGuestStore.getState().migratedRecipeIds[migratedIdKey('user-b', recipe.id)]
    ).toBeUndefined();
  });

  it('does not reuse another account\'s migrated id map', async () => {
    const s = useGuestStore.getState();
    const recipe = s.addRecipe(soupInput);
    // Map recorded under user-b only; migrating into user-a must upload.
    s.recordMigratedRecipe(recipe.id, 'b-server-recipe', 'user-b');
    mockedGet.mockResolvedValue({ data: { user: makeUser('user-a') } });
    mockedPost.mockResolvedValue({ data: { recipe: { id: 'a-server-recipe' } } });
    const result = await migrateGuestData();
    expect(result.recipesMigrated).toBe(1);
    expect(mockedPost).toHaveBeenCalledWith(
      '/recipes',
      expect.objectContaining({ title: 'Guest Soup' })
    );
  });

  it('dangling slotted guest id does not wedge plan migration', async () => {
    const s = useGuestStore.getState();
    const plan = s.createMealPlan('2026-11-23');
    // Slot a recipe object that is not in the guest store (deleted
    // before slot cleanup existed).
    const ghost = {
      ...soupInput,
      id: 'guest-ghost',
      slug: 'ghost',
      totalTime: 25,
      difficulty: 'easy' as const,
      tags: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    s.assignSlot(plan.id, 'Monday', 'lunch', ghost);
    mockedGet.mockResolvedValue({ data: { user: makeUser('user-a') } });
    mockedPost.mockResolvedValue({ data: { plan: { id: 'server-plan-1' } } });
    const result = await migrateGuestData();
    expect(result.plansMigrated).toBe(1);
    expect(result.plansFailed).toBe(0);
    const posted = mockedPost.mock.calls.find((c) => c[0] === '/mealplans')?.[1] as {
      days: Array<{ day: string; lunch: unknown }>;
    };
    expect(posted.days.find((d) => d.day === 'Monday')?.lunch).toEqual([]);
  });

  it('cleanup does not wipe pantry items added during the run', async () => {
    const s = useGuestStore.getState();
    s.addPantryItem({ ingredient: 'tomato', quantity: '3', unit: 'pcs' });
    mockedGet.mockResolvedValue({ data: { user: makeUser('user-a') } });
    mockedPatch.mockImplementation(async () => {
      // Added while migration is running: not migrated, must survive.
      useGuestStore.getState().addPantryItem({ ingredient: 'rice', quantity: '1', unit: 'kg' });
      return { data: { user: makeUser('user-a') } };
    });
    await migrateGuestData();
    expect(useGuestStore.getState().pantry.map((p) => p.ingredient)).toEqual(['rice']);
  });
});

describe('login clears previous identity caches', () => {
  it('useLogin clears the query cache before adopting the new user', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(['mealplans', 'user-a'], [{ id: 'p1' }]);
    mockedPost.mockResolvedValue({ data: { user: makeUser('user-b') } });
    const { result } = renderHook(() => useLogin(), { wrapper: wrapperWith(qc) });
    await act(async () => {
      await result.current.mutateAsync({ email: 'b@example.com', password: 'x' });
    });
    expect(useAuthStore.getState().user?.id).toBe('user-b');
    expect(qc.getQueryData(['mealplans', 'user-a'])).toBeUndefined();
  });
});

describe('profile lost-update precondition', () => {
  it('sends expectedUpdatedAt and retries a name change once after 409', async () => {
    useAuthStore.setState({
      user: makeUser('user-a', { updatedAt: '2026-01-01T00:00:00.000Z' }),
    });
    mockedPatch
      .mockRejectedValueOnce({ response: { status: 409 } })
      .mockResolvedValueOnce({
        data: { user: makeUser('user-a', { name: 'New Name', updatedAt: '2026-01-02T00:00:00.000Z' }) },
      });
    mockedGet.mockResolvedValue({
      data: {
        user: makeUser('user-a', { updatedAt: '2026-01-02T00:00:00.000Z' }),
        scheduledDeletion: null,
      },
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useUpdateProfile(), { wrapper: wrapperWith(qc) });
    await act(async () => {
      await result.current.mutateAsync({ name: 'New Name' });
    });
    expect(mockedPatch).toHaveBeenCalledTimes(2);
    expect(mockedPatch.mock.calls[0]?.[1]).toEqual({
      name: 'New Name',
      expectedUpdatedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(mockedPatch.mock.calls[1]?.[1]).toEqual({
      name: 'New Name',
      expectedUpdatedAt: '2026-01-02T00:00:00.000Z',
    });
    expect(useAuthStore.getState().user?.name).toBe('New Name');
  });

  it('does not retry a stale whole-array pantry write after 409', async () => {
    useAuthStore.setState({
      user: makeUser('user-a', { updatedAt: '2026-01-01T00:00:00.000Z' }),
    });
    mockedPatch.mockRejectedValueOnce({ response: { status: 409 } });
    mockedGet.mockResolvedValue({
      data: {
        user: makeUser('user-a', {
          updatedAt: '2026-01-02T00:00:00.000Z',
          pantry: [{ ingredient: 'fresh' }],
        }),
        scheduledDeletion: null,
      },
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useUpdateProfile(), { wrapper: wrapperWith(qc) });
    await act(async () => {
      await expect(
        result.current.mutateAsync({ pantry: [{ ingredient: 'stale' }] })
      ).rejects.toBeDefined();
    });
    expect(mockedPatch).toHaveBeenCalledTimes(1);
    // Fresh profile adopted so the UI shows current state.
    expect(useAuthStore.getState().user?.pantry).toEqual([{ ingredient: 'fresh' }]);
  });
});

describe('grocery bulk/transfer/delete queue handling', () => {
  const list: GroceryList = {
    id: 'g1',
    user: 'user-a',
    mealPlan: 'p1',
    items: [
      { _id: 'i1', ingredient: 'tomato', category: 'produce', checked: false },
      { _id: 'i2', ingredient: 'rice', category: 'pantry', checked: false, inPantry: true },
    ],
  };

  it('select-all queues per-item patches on retryable failure', async () => {
    cacheGroceryList(list);
    mockedPatch.mockRejectedValue({ response: { status: 503 } });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(['grocery', 'user-a', 'g1'], list);
    const { result } = renderHook(() => useSetAllGroceryItemsChecked(), {
      wrapper: wrapperWith(qc),
    });
    await act(async () => {
      await result.current.mutateAsync({
        listId: 'g1',
        checked: true,
        inPantryItemIds: ['i2'],
      });
    });
    const queue = getOfflineGroceryQueue();
    // Only the buyable line is queued; the In-pantry line is skipped.
    expect(queue).toHaveLength(1);
    expect(queue[0]).toEqual(
      expect.objectContaining({ itemId: 'i1', patch: { checked: true }, userId: 'user-a' })
    );
  });

  it('select-all success retires queued checked patches', async () => {
    cacheGroceryList(list);
    queueOfflineGroceryUpdate('g1', 'i1', { checked: false, quantity: 3 });
    mockedPatch.mockResolvedValue({
      data: {
        list: {
          ...list,
          items: list.items.map((it) => ({ ...it, checked: it._id === 'i1' })),
        },
      },
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useSetAllGroceryItemsChecked(), {
      wrapper: wrapperWith(qc),
    });
    await act(async () => {
      await result.current.mutateAsync({ listId: 'g1', checked: true, inPantryItemIds: ['i2'] });
    });
    const queue = getOfflineGroceryQueue();
    expect(queue).toHaveLength(1);
    expect(queue[0]?.patch).toEqual({ quantity: 3 });
  });

  it('transfer success retires queued patches for transferred items', async () => {
    queueOfflineGroceryUpdate('g1', 'i1', { checked: true });
    queueOfflineGroceryUpdate('g1', 'i2', { quantity: 2 });
    mockedPost.mockResolvedValue({
      data: { message: 'ok', count: 1, pantry: [{ ingredient: 'tomato' }] },
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useTransferToPantry(), {
      wrapper: wrapperWith(qc),
    });
    await act(async () => {
      await result.current.mutateAsync({ listId: 'g1', itemIds: ['i1'] });
    });
    expect(getOfflineGroceryQueue().map((q) => q.itemId)).toEqual(['i2']);
  });

  it('delete evicts cache and purges queued patches', async () => {
    cacheGroceryList(list);
    queueOfflineGroceryUpdate('g1', 'i1', { checked: true });
    mockedDelete.mockResolvedValue({ data: { success: true } });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useDeleteGroceryList(), {
      wrapper: wrapperWith(qc),
    });
    await act(async () => {
      await result.current.mutateAsync('g1');
    });
    expect(getCachedGroceryList('g1')).toBeNull();
    expect(getOfflineGroceryQueue()).toHaveLength(0);
  });
});

describe('offline queue retry timer', () => {
  it('retries a still-queued edit after backoff without a new trigger', async () => {
    vi.useFakeTimers();
    try {
      queueOfflineGroceryUpdate('list-1', 'item-1', { checked: true });
      mockedPatch.mockRejectedValueOnce({ response: { status: 503 } });
      mockedPatch.mockResolvedValue({ data: {} });
      const { unmount } = renderHook(() => useNetworkStatus());
      // Mount flush fails (503); the retry timer is armed.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(mockedPatch).toHaveBeenCalledTimes(1);
      expect(getOfflineGroceryQueue()).toHaveLength(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(mockedPatch).toHaveBeenCalledTimes(2);
      expect(getOfflineGroceryQueue()).toHaveLength(0);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});
