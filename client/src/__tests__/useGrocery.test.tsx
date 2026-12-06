import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import {
  cacheGroceryList,
  getCachedGroceryList,
  getOfflineGroceryQueue,
  queueOfflineGroceryUpdate,
} from '@/lib/offlineSync';
import {
  useGroceryList,
  useSetAllGroceryItemsChecked,
  useUpdateGroceryItem,
} from '@/hooks/useGrocery';
import type { GroceryList, User } from '@/types';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const get = api.get as unknown as ReturnType<typeof vi.fn>;
const patch = api.patch as unknown as ReturnType<typeof vi.fn>;

const testUser: User = {
  id: 'u1',
  name: 'Test',
  email: 't@x.com',
  role: 'user',
  pantry: [],
  dietaryPreferences: [],
  allergies: [],
};

const sampleList: GroceryList = {
  id: 'g1',
  user: 'u1',
  mealPlan: 'p1',
  items: [{ _id: 'i1', ingredient: 'tomato', category: 'produce', checked: false, quantity: 1 }],
};

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

describe('useGroceryList cache fallback (Fix 3b)', () => {
  beforeEach(() => {
    localStorage.clear();
    get.mockReset();
    useAuthStore.setState({ user: testUser, authedAt: null });
    // Seed the cache for this account so the fallback has something to serve.
    cacheGroceryList(sampleList);
  });

  it('serves the cache on a network error (no response)', async () => {
    get.mockRejectedValueOnce(new Error('Network Error'));

    const { result } = renderHook(() => useGroceryList('g1'), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(sampleList);
  });

  it('does NOT serve the cache on a 404 response error', async () => {
    get.mockRejectedValueOnce({ response: { status: 404, data: { message: 'Not found' } } });

    const { result } = renderHook(() => useGroceryList('g1'), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    expect(
      (result.current.error as { response?: { status?: number } })?.response?.status
    ).toBe(404);
  });

  it('does NOT serve the cache on a 401 response error', async () => {
    get.mockRejectedValueOnce({ response: { status: 401, data: { message: 'Unauthorized' } } });

    const { result } = renderHook(() => useGroceryList('g1'), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    expect(
      (result.current.error as { response?: { status?: number } })?.response?.status
    ).toBe(401);
  });

  it('returns the server list on success and refreshes the cache', async () => {
    const fresh: GroceryList = { ...sampleList, items: [] };
    get.mockResolvedValueOnce({ data: { list: fresh } });

    const { result } = renderHook(() => useGroceryList('g1'), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(fresh);
  });
});

describe('useSetAllGroceryItemsChecked optimistic update', () => {
  const list: GroceryList = {
    id: 'g2',
    user: 'u1',
    mealPlan: 'p1',
    items: [
      { _id: 'buy', ingredient: 'tomato', category: 'produce', checked: false },
      // Stored badge is stale (false); the page's assessed ids say this
      // line is covered by the pantry.
      { _id: 'covered', ingredient: 'rice', category: 'pantry', checked: true, inPantry: false },
    ],
  };

  beforeEach(() => {
    localStorage.clear();
    patch.mockReset();
    useAuthStore.setState({ user: testUser, authedAt: null });
  });

  it('select-all optimistically checks buyable lines only, never In pantry lines', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(['grocery', 'u1', 'g2'], list);
    const localWrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    // Server response never lands during the assertion: what we read
    // back is purely the optimistic cache state.
    patch.mockReturnValueOnce(new Promise(() => undefined));

    const { result } = renderHook(() => useSetAllGroceryItemsChecked(), {
      wrapper: localWrapper,
    });
    act(() => {
      result.current.mutate({
        listId: 'g2',
        checked: true,
        inPantryItemIds: ['covered'],
      });
    });

    await waitFor(() => {
      const cached = qc.getQueryData<GroceryList>(['grocery', 'u1', 'g2']);
      expect(cached?.items.find((i) => i._id === 'buy')?.checked).toBe(true);
    });
    const cached = qc.getQueryData<GroceryList>(['grocery', 'u1', 'g2']);
    expect(cached?.items.find((i) => i._id === 'covered')?.checked).toBe(false);
  });

  it('permanently rejected select-all rolls back both React Query and the offline cache', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(['grocery', 'u1', 'g2'], list);
    cacheGroceryList(list);
    const localWrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    patch.mockRejectedValueOnce({ response: { status: 400 } });

    const { result } = renderHook(() => useSetAllGroceryItemsChecked(), {
      wrapper: localWrapper,
    });
    act(() => {
      result.current.mutate({
        listId: 'g2',
        checked: true,
        inPantryItemIds: ['covered'],
      });
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    // Neither cache keeps the rejected optimistic checkmarks.
    expect(qc.getQueryData<GroceryList>(['grocery', 'u1', 'g2'])).toEqual(list);
    expect(getCachedGroceryList('g2')).toEqual(list);
  });

  it('deselect-all optimistically clears every line', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(['grocery', 'u1', 'g2'], {
      ...list,
      items: list.items.map((i) => ({ ...i, checked: true })),
    });
    const localWrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    patch.mockReturnValueOnce(new Promise(() => undefined));

    const { result } = renderHook(() => useSetAllGroceryItemsChecked(), {
      wrapper: localWrapper,
    });
    act(() => {
      result.current.mutate({ listId: 'g2', checked: false, inPantryItemIds: ['covered'] });
    });

    await waitFor(() => {
      const cached = qc.getQueryData<GroceryList>(['grocery', 'u1', 'g2']);
      expect(cached?.items.every((i) => !i.checked)).toBe(true);
    });
  });
});

describe('useUpdateGroceryItem queue behaviour', () => {
  beforeEach(() => {
    localStorage.clear();
    patch.mockReset();
    useAuthStore.setState({ user: testUser, authedAt: null });
    cacheGroceryList(sampleList);
  });

  it('does not queue a 404 rejection', async () => {
    patch.mockRejectedValue({ response: { status: 404 } });
    const { result } = renderHook(() => useUpdateGroceryItem(), { wrapper });
    await act(async () => {
      await expect(
        result.current.mutateAsync({ listId: 'g1', itemId: 'i1', patch: { checked: true } })
      ).rejects.toBeTruthy();
    });
    expect(getOfflineGroceryQueue()).toHaveLength(0);
  });

  it('queues a 5xx failure for replay', async () => {
    patch.mockRejectedValue({ response: { status: 503 } });
    const { result } = renderHook(() => useUpdateGroceryItem(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({
        listId: 'g1', itemId: 'i1', patch: { checked: true },
      });
    });
    expect(getOfflineGroceryQueue()).toHaveLength(1);
  });

  it('successful write retires the older queued value for the same field', async () => {
    queueOfflineGroceryUpdate('g1', 'i1', { checked: true, quantity: 2 });
    patch.mockResolvedValue({ data: { list: sampleList } });
    const { result } = renderHook(() => useUpdateGroceryItem(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({
        listId: 'g1', itemId: 'i1', patch: { checked: false },
      });
    });
    const queue = getOfflineGroceryQueue();
    expect(queue).toHaveLength(1);
    expect(queue[0]!.patch).toEqual({ quantity: 2 });
  });
});
