import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { api, AccountSwitchedError } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { handleCrossTabStorageEvent } from '@/hooks/useCrossTabSync';
import { useMealPlanRealtime } from '@/hooks/useMealPlanRealtime';
import { useGroceryRealtime } from '@/hooks/useGroceryRealtime';
import { disconnectRealtimeSocket, realtimeSocketUserId } from '@/lib/realtime';
import {
  applyQueuedGroceryPatches,
  cacheGroceryList,
  getCachedGroceryList,
  queueOfflineGroceryUpdate,
  GROCERY_CACHE_TTL_MS,
} from '@/lib/offlineSync';
import type { GroceryList, User } from '@/types';
import type { RecipeInput } from '@/hooks/useRecipes';

const socketState = vi.hoisted(() => {
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  const socket = {
    connected: false,
    emit: vi.fn(),
    on: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      handlers.set(event, [...(handlers.get(event) ?? []), fn]);
    }),
    off: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      handlers.set(
        event,
        (handlers.get(event) ?? []).filter((h) => h !== fn)
      );
    }),
    disconnect: vi.fn(() => {
      socket.connected = false;
    }),
    connect: vi.fn(() => {
      socket.connected = true;
    }),
    fire(event: string) {
      for (const fn of handlers.get(event) ?? []) fn();
    },
    reset() {
      handlers.clear();
      socket.connected = false;
      socket.emit.mockClear();
      socket.disconnect.mockClear();
      socket.connect.mockClear();
    },
  };
  return { socket };
});

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => socketState.socket),
}));

function makeUser(id: string): User {
  return {
    id,
    name: `User ${id}`,
    email: `${id}@example.com`,
    role: 'user',
    pantry: [],
    dietaryPreferences: [],
    allergies: [],
  };
}

function writePersistedAuth(user: User | null) {
  localStorage.setItem(
    'mealmate.auth',
    JSON.stringify({ state: { user, scheduledDeletion: null }, version: 0 })
  );
}

const sampleList: GroceryList = {
  id: 'g1',
  user: 'user-a',
  mealPlan: 'p1',
  items: [
    { _id: 'i1', ingredient: 'tomato', category: 'produce', checked: false, quantity: 1 },
  ],
};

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

beforeEach(() => {
  localStorage.clear();
  queryClient.clear();
  disconnectRealtimeSocket();
  socketState.socket.reset();
  useAuthStore.setState({ user: null, scheduledDeletion: null, authedAt: null });
  useGuestStore.getState().clearAll();
});

describe('cross-tab identity guard (api interceptor)', () => {
  it('blocks a mutation when another tab switched accounts', async () => {
    useAuthStore.setState({ user: makeUser('user-a') });
    // Another tab signed in as B: persisted identity + cookie are B,
    // this tab still shows A.
    writePersistedAuth(makeUser('user-b'));
    const adapter = vi.fn(async () => {
      throw new Error('adapter must not be called');
    });
    await expect(
      api.patch('/auth/me', { pantry: [] }, { adapter })
    ).rejects.toBeInstanceOf(AccountSwitchedError);
    expect(adapter).not.toHaveBeenCalled();
  });

  it('blocks reads too, but allows the session check and login', async () => {
    useAuthStore.setState({ user: makeUser('user-a') });
    writePersistedAuth(makeUser('user-b'));
    const okAdapter = vi.fn(async (config: Parameters<import('axios').AxiosAdapter>[0]) => ({
      data: { user: makeUser('user-b') },
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    }));
    await expect(api.get('/grocery', { adapter: okAdapter })).rejects.toBeInstanceOf(
      AccountSwitchedError
    );
    await expect(api.get('/auth/me', { adapter: okAdapter })).resolves.toBeDefined();
    await expect(
      api.post('/auth/login', { email: 'x', password: 'y' }, { adapter: okAdapter })
    ).resolves.toBeDefined();
  });

  it('401 session check clears query + grocery caches (not only explicit logout)', async () => {
    useAuthStore.setState({ user: makeUser('user-a'), authedAt: null });
    queryClient.setQueryData(['grocery', 'user-a'], [sampleList]);
    cacheGroceryList(sampleList);
    expect(getCachedGroceryList('g1')).not.toBeNull();
    const adapter = async () => {
      throw {
        response: { status: 401, data: { message: 'Unauthorized' } },
        config: { url: '/auth/me', method: 'get' },
        message: 'Request failed',
      };
    };
    await expect(api.get('/auth/me', { adapter })).rejects.toBeDefined();
    expect(useAuthStore.getState().user).toBeNull();
    expect(queryClient.getQueryData(['grocery', 'user-a'])).toBeUndefined();
    expect(getCachedGroceryList('g1')).toBeNull();
  });
});

describe('cross-tab storage sync', () => {
  it('rehydrates auth, clears caches and reloads on account switch', async () => {
    useAuthStore.setState({ user: makeUser('user-a') });
    const qc = new QueryClient();
    qc.setQueryData(['mealplans', 'user-a'], [{ id: 'p1' }]);
    cacheGroceryList(sampleList);
    writePersistedAuth(makeUser('user-b'));
    const reload = vi.fn();
    await handleCrossTabStorageEvent(
      { key: 'mealmate.auth', newValue: localStorage.getItem('mealmate.auth') },
      { queryClient: qc, reload }
    );
    expect(useAuthStore.getState().user?.id).toBe('user-b');
    expect(qc.getQueryData(['mealplans', 'user-a'])).toBeUndefined();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('same-account persisted update does not reload', async () => {
    useAuthStore.setState({ user: makeUser('user-a') });
    writePersistedAuth({ ...makeUser('user-a'), name: 'Renamed' });
    const reload = vi.fn();
    await handleCrossTabStorageEvent(
      { key: 'mealmate.auth', newValue: localStorage.getItem('mealmate.auth') },
      { queryClient: new QueryClient(), reload }
    );
    expect(useAuthStore.getState().user?.name).toBe('Renamed');
    expect(reload).not.toHaveBeenCalled();
  });

  it('rehydrates the guest store from another tab', async () => {
    const guestState = {
      pantry: [{ ingredient: 'rice', quantity: '1', unit: 'kg' }],
      dietaryPreferences: [],
      cookingHistory: [],
      allergies: [],
      mealPlans: [],
      groceryLists: [],
      recipes: [],
      migratedPlanIds: {},
      migratedRecipeIds: {},
    };
    localStorage.setItem(
      'mealmate.guest',
      JSON.stringify({ state: guestState, version: 0 })
    );
    await handleCrossTabStorageEvent(
      { key: 'mealmate.guest', newValue: localStorage.getItem('mealmate.guest') },
      { queryClient: new QueryClient(), reload: vi.fn() }
    );
    expect(useGuestStore.getState().pantry).toHaveLength(1);
    expect(useGuestStore.getState().pantry[0]?.ingredient).toBe('rice');
  });
});

describe('guest recipe slot hygiene', () => {
  it('deleteRecipe clears dangling plan slots', () => {
    const s = useGuestStore.getState();
    const recipe = s.addRecipe(soupInput);
    const plan = s.createMealPlan('2026-11-23');
    s.assignSlot(plan.id, 'Monday', 'lunch', recipe);
    s.deleteRecipe(recipe.id);
    const stored = useGuestStore.getState().mealPlans[0]!;
    expect(stored.days.find((d) => d.day === 'Monday')?.lunch).toEqual([]);
  });

  it('updateRecipe refreshes slotted copies', () => {
    const s = useGuestStore.getState();
    const recipe = s.addRecipe(soupInput);
    const plan = s.createMealPlan('2026-11-23');
    s.assignSlot(plan.id, 'Monday', 'lunch', recipe);
    s.updateRecipe(recipe.id, { title: 'Renamed Soup' });
    const lunch = useGuestStore.getState().mealPlans[0]!.days.find(
      (d) => d.day === 'Monday'
    )?.lunch;
    const first = lunch?.[0];
    expect(first && typeof first !== 'string' ? first.title : undefined).toBe(
      'Renamed Soup'
    );
  });
});

describe('grocery cache TTL + queued overlay', () => {
  it('evicts expired and legacy cache entries', () => {
    useAuthStore.setState({ user: makeUser('user-a') });
    cacheGroceryList(sampleList);
    expect(getCachedGroceryList('g1')).toEqual(sampleList);
    // Age the entry past the TTL.
    const key = 'mealmate_grocery_cache_user-a:g1';
    const parsed = JSON.parse(localStorage.getItem(key)!) as { cachedAt: number };
    parsed.cachedAt = Date.now() - GROCERY_CACHE_TTL_MS - 1;
    localStorage.setItem(key, JSON.stringify(parsed));
    expect(getCachedGroceryList('g1')).toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
    // Legacy bare-list entry: unprovable age, evicted.
    localStorage.setItem(key, JSON.stringify(sampleList));
    expect(getCachedGroceryList('g1')).toBeNull();
  });

  it('overlay keeps queued edits on top of a refetched server list', () => {
    useAuthStore.setState({ user: makeUser('user-a') });
    queueOfflineGroceryUpdate('g1', 'i1', { checked: true, quantity: 5 });
    const overlaid = applyQueuedGroceryPatches(sampleList);
    expect(overlaid.items[0]?.checked).toBe(true);
    expect(overlaid.items[0]?.quantity).toBe(5);
    // Another account's queue does not overlay.
    useAuthStore.setState({ user: makeUser('user-b') });
    expect(applyQueuedGroceryPatches(sampleList).items[0]?.checked).toBe(false);
  });
});

describe('realtime hooks', () => {
  function wrapper(qc: QueryClient) {
    return function Wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    };
  }

  it('meal plan: rejoins on reconnect and invalidates scoped keys', () => {
    useAuthStore.setState({ user: makeUser('user-a') });
    const qc = new QueryClient();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    renderHook(() => useMealPlanRealtime('plan-1'), { wrapper: wrapper(qc) });
    expect(realtimeSocketUserId()).toBe('user-a');
    // Initial connect joins; a reconnect rejoins.
    act(() => socketState.socket.fire('connect'));
    act(() => socketState.socket.fire('connect'));
    expect(socketState.socket.emit).toHaveBeenCalledTimes(2);
    expect(socketState.socket.emit).toHaveBeenCalledWith('mealplan:join', 'plan-1');
    act(() => socketState.socket.fire('mealplan:updated'));
    const keys = invalidate.mock.calls.map((c) => c[0]?.queryKey);
    expect(keys).toContainEqual(['mealplan', 'user-a', 'plan-1']);
    expect(keys).toContainEqual(['mealplans', 'user-a']);
    expect(keys).toContainEqual(['grocery', 'user-a']);
  });

  it('grocery: joins, invalidates scoped keys, account switch disconnects', () => {
    useAuthStore.setState({ user: makeUser('user-a') });
    const qc = new QueryClient();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    const { rerender } = renderHook(() => useGroceryRealtime('g1'), {
      wrapper: wrapper(qc),
    });
    act(() => socketState.socket.fire('connect'));
    expect(socketState.socket.emit).toHaveBeenCalledWith('grocery:join', 'g1');
    act(() => socketState.socket.fire('grocery:updated'));
    const keys = invalidate.mock.calls.map((c) => c[0]?.queryKey);
    expect(keys).toContainEqual(['grocery', 'user-a', 'g1']);
    expect(keys).toContainEqual(['grocery', 'user-a']);
    // Switch account: old socket disconnected, new one pinned to B.
    act(() => useAuthStore.setState({ user: makeUser('user-b') }));
    rerender();
    expect(socketState.socket.disconnect).toHaveBeenCalled();
    expect(realtimeSocketUserId()).toBe('user-b');
  });
});
