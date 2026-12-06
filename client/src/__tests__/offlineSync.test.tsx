import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import {
  cacheGroceryList,
  clearGroceryCache,
  flushOfflineGroceryQueue,
  getCachedGroceryList,
  getOfflineGroceryQueue,
  isRetryableGroceryError,
  queueOfflineGroceryUpdate,
  retireSupersededQueuedFields,
  useNetworkStatus,
} from '@/lib/offlineSync';
import type { GroceryList, User } from '@/types';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: {
      get: vi.fn(),
      post: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const patch = api.patch as unknown as ReturnType<typeof vi.fn>;

function setOnline(value: boolean) {
  Object.defineProperty(window.navigator, 'onLine', {
    value,
    configurable: true,
  });
}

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

function sampleList(): GroceryList {
  return {
    id: 'g1',
    user: 'user-a',
    mealPlan: 'p1',
    items: [{ _id: 'i1', ingredient: 'tomato', category: 'produce', checked: false, quantity: 1 }],
  };
}

function cacheKeys(): string[] {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && key.startsWith('mealmate_grocery_cache_')) keys.push(key);
  }
  return keys;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('offline grocery queue flush', () => {
  beforeEach(() => {
    localStorage.clear();
    patch.mockReset();
    patch.mockResolvedValue({ data: {} });
    setOnline(true);
    useAuthStore.setState({ user: makeUser('user-a'), authedAt: null });
  });

  afterEach(() => {
    setOnline(true);
  });

  it('flushOfflineGroceryQueue sends the queued PATCH and clears the queue', async () => {
    queueOfflineGroceryUpdate('list-1', 'item-1', { checked: true });
    expect(getOfflineGroceryQueue()).toHaveLength(1);

    const synced = await flushOfflineGroceryQueue();

    expect(synced).toBe(1);
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledWith('/grocery/list-1/items', {
      itemId: 'item-1',
      checked: true,
    });
    expect(getOfflineGroceryQueue()).toHaveLength(0);
  });

  it('useNetworkStatus flushes a queued edit on mount when online', async () => {
    queueOfflineGroceryUpdate('list-1', 'item-1', { checked: true });

    const { unmount } = renderHook(() => useNetworkStatus());

    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch).toHaveBeenCalledWith('/grocery/list-1/items', {
      itemId: 'item-1',
      checked: true,
    });
    await waitFor(() => expect(getOfflineGroceryQueue()).toHaveLength(0));
    unmount();
  });

  it('useNetworkStatus flushes a queued edit on reconnect (online event)', async () => {
    setOnline(false);
    queueOfflineGroceryUpdate('list-1', 'item-1', { checked: true });

    const { result, unmount } = renderHook(() => useNetworkStatus());
    expect(result.current.isOnline).toBe(false);
    // Still offline: nothing is sent yet.
    expect(patch).not.toHaveBeenCalled();

    setOnline(true);
    window.dispatchEvent(new Event('online'));

    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch).toHaveBeenCalledWith('/grocery/list-1/items', {
      itemId: 'item-1',
      checked: true,
    });
    await waitFor(() => expect(getOfflineGroceryQueue()).toHaveLength(0));
    expect(result.current.isOnline).toBe(true);
    unmount();
  });
});

describe('queue retryability and superseded fields', () => {
  beforeEach(() => {
    localStorage.clear();
    patch.mockReset();
    patch.mockResolvedValue({ data: {} });
    setOnline(true);
    useAuthStore.setState({ user: makeUser('user-a'), authedAt: null });
  });

  it('only permanent rejections (400/404/409) are not retryable', () => {
    expect(isRetryableGroceryError(new Error('Network Error'))).toBe(true);
    expect(isRetryableGroceryError({ response: { status: 500 } })).toBe(true);
    expect(isRetryableGroceryError({ response: { status: 503 } })).toBe(true);
    expect(isRetryableGroceryError({ response: { status: 404 } })).toBe(false);
    expect(isRetryableGroceryError({ response: { status: 400 } })).toBe(false);
    expect(isRetryableGroceryError({ response: { status: 409 } })).toBe(false);
    // Auth failures retain the edit for replay after sign-in.
    expect(isRetryableGroceryError({ response: { status: 401 } })).toBe(true);
    expect(isRetryableGroceryError({ response: { status: 403 } })).toBe(true);
  });

  it('flush drops a permanently rejected entry instead of retrying forever', async () => {
    queueOfflineGroceryUpdate('list-1', 'item-1', { checked: true });
    patch.mockRejectedValue({ response: { status: 404 } });
    await flushOfflineGroceryQueue();
    expect(getOfflineGroceryQueue()).toHaveLength(0);
  });

  it('flush keeps a retryable failure queued', async () => {
    queueOfflineGroceryUpdate('list-1', 'item-1', { checked: true });
    patch.mockRejectedValue({ response: { status: 503 } });
    await flushOfflineGroceryQueue();
    expect(getOfflineGroceryQueue()).toHaveLength(1);
  });

  it('newer successful write retires superseded fields, keeps unrelated', () => {
    queueOfflineGroceryUpdate('list-1', 'item-1', { checked: true, quantity: 2 });
    queueOfflineGroceryUpdate('list-1', 'item-2', { checked: true });
    retireSupersededQueuedFields('list-1', 'item-1', { checked: false });
    const queue = getOfflineGroceryQueue();
    expect(queue).toHaveLength(2);
    expect(queue.find((q) => q.itemId === 'item-1')!.patch).toEqual({ quantity: 2 });
    expect(queue.find((q) => q.itemId === 'item-2')!.patch).toEqual({ checked: true });
    retireSupersededQueuedFields('list-1', 'item-1', { quantity: 5 });
    expect(getOfflineGroceryQueue()).toHaveLength(1);
  });
});

describe('grocery cache is scoped per account (Fix 3)', () => {
  beforeEach(() => {
    localStorage.clear();
    useAuthStore.setState({ user: null, authedAt: null });
  });

  it('cache key differs per user: user B cannot read user A’s cached list', () => {
    useAuthStore.setState({ user: makeUser('user-a') });
    cacheGroceryList(sampleList());
    expect(getCachedGroceryList('g1')).toEqual(sampleList());

    useAuthStore.setState({ user: makeUser('user-b') });
    expect(getCachedGroceryList('g1')).toBeNull();

    // Switching back to A restores access to A's own entry.
    useAuthStore.setState({ user: makeUser('user-a') });
    expect(getCachedGroceryList('g1')).toEqual(sampleList());
  });

  it('a guest-scoped entry is not readable as a signed-in user (and vice versa)', () => {
    useAuthStore.setState({ user: null });
    cacheGroceryList(sampleList());
    expect(getCachedGroceryList('g1')).toEqual(sampleList());

    useAuthStore.setState({ user: makeUser('user-a') });
    expect(getCachedGroceryList('g1')).toBeNull();

    // A signed-in entry is not readable as a guest either.
    cacheGroceryList({ ...sampleList(), id: 'g2' });
    expect(getCachedGroceryList('g2')).not.toBeNull();
    useAuthStore.setState({ user: null });
    expect(getCachedGroceryList('g2')).toBeNull();
    // The guest's own entry is untouched by the signed-in caching.
    expect(getCachedGroceryList('g1')).toEqual(sampleList());
  });

  it('clearGroceryCache removes scoped and legacy unscoped keys but keeps the queue', () => {
    useAuthStore.setState({ user: makeUser('user-a') });
    cacheGroceryList(sampleList());
    // Legacy key from before per-account scoping (list id only, no scope).
    localStorage.setItem('mealmate_grocery_cache_g1', JSON.stringify(sampleList()));
    localStorage.setItem('unrelated-key', 'keep-me');
    queueOfflineGroceryUpdate('list-1', 'item-1', { checked: true });

    clearGroceryCache();

    expect(cacheKeys()).toHaveLength(0);
    expect(localStorage.getItem('unrelated-key')).toBe('keep-me');
    // The offline queue is deliberately NOT cleared by the cache sweep.
    expect(getOfflineGroceryQueue()).toHaveLength(1);
  });
});

describe('flush does not lose edits made during replay (Fix 4)', () => {
  beforeEach(() => {
    localStorage.clear();
    patch.mockReset();
    patch.mockResolvedValue({ data: {} });
    setOnline(true);
    useAuthStore.setState({ user: makeUser('user-a'), authedAt: null });
  });

  afterEach(() => {
    setOnline(true);
  });

  it('an edit enqueued during a flush is sent (same flush picks it up) and not lost', async () => {
    const first = deferred<{ data: Record<string, never> }>();
    patch.mockImplementationOnce(() => first.promise);

    queueOfflineGroceryUpdate('list-1', 'item-1', { checked: true });
    const flushing = flushOfflineGroceryQueue();

    // Enqueue a second edit while the first PATCH is still in flight.
    queueOfflineGroceryUpdate('list-1', 'item-2', { checked: true });
    first.resolve({ data: {} });

    const synced = await flushing;

    expect(synced).toBe(2);
    expect(patch).toHaveBeenCalledTimes(2);
    expect(patch).toHaveBeenCalledWith('/grocery/list-1/items', {
      itemId: 'item-2',
      checked: true,
    });
    expect(getOfflineGroceryQueue()).toHaveLength(0);
  });

  it('a merge into an entry being flushed mints a new id and the merged patch is not lost', async () => {
    queueOfflineGroceryUpdate('list-1', 'item-1', { checked: true });
    const originalId = getOfflineGroceryQueue()[0]!.id;

    const first = deferred<{ data: Record<string, never> }>();
    patch.mockImplementationOnce(() => first.promise);
    const flushing = flushOfflineGroceryQueue();

    // Merge a second patch into the entry that is mid-flush.
    queueOfflineGroceryUpdate('list-1', 'item-1', { quantity: 5 });
    const merged = getOfflineGroceryQueue()[0]!;
    expect(merged.id).not.toBe(originalId);
    expect(merged.patch).toEqual({ checked: true, quantity: 5 });

    first.resolve({ data: {} });
    const synced = await flushing;

    // Old patch sent, then the merged patch sent — nothing lost.
    expect(synced).toBe(2);
    expect(patch).toHaveBeenCalledWith('/grocery/list-1/items', {
      itemId: 'item-1',
      checked: true,
      quantity: 5,
    });
    expect(getOfflineGroceryQueue()).toHaveLength(0);
  });

  it('concurrent flushes share one pass: no double-send and no lost entries', async () => {
    queueOfflineGroceryUpdate('list-1', 'item-1', { checked: true });
    queueOfflineGroceryUpdate('list-1', 'item-2', { checked: true });

    const [a, b] = await Promise.all([
      flushOfflineGroceryQueue(),
      flushOfflineGroceryQueue(),
    ]);

    expect(a).toBe(2);
    expect(b).toBe(2);
    expect(patch).toHaveBeenCalledTimes(2);
    expect(patch).toHaveBeenCalledWith('/grocery/list-1/items', {
      itemId: 'item-1',
      checked: true,
    });
    expect(patch).toHaveBeenCalledWith('/grocery/list-1/items', {
      itemId: 'item-2',
      checked: true,
    });
    expect(getOfflineGroceryQueue()).toHaveLength(0);
  });

  it('a failed entry stays queued and is not retried in a tight loop within the flush', async () => {
    patch.mockRejectedValueOnce(new Error('boom'));
    queueOfflineGroceryUpdate('list-1', 'item-1', { checked: true });
    queueOfflineGroceryUpdate('list-1', 'item-2', { checked: true });

    const synced = await flushOfflineGroceryQueue();

    expect(synced).toBe(1);
    expect(patch).toHaveBeenCalledTimes(2);
    const remaining = getOfflineGroceryQueue();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.itemId).toBe('item-1');
  });
});

describe('offline queue is scoped by account', () => {
  beforeEach(() => {
    localStorage.clear();
    patch.mockReset();
    patch.mockResolvedValue({ data: {} });
    setOnline(true);
    useAuthStore.setState({ user: makeUser('user-a'), authedAt: null });
  });

  it('stamps the account and flushes only for that account', async () => {
    queueOfflineGroceryUpdate('list-1', 'item-1', { checked: true });
    expect(getOfflineGroceryQueue()[0]!.userId).toBe('user-a');

    // Another account's session neither sends nor discards the edit.
    useAuthStore.setState({ user: makeUser('user-b'), authedAt: null });
    expect(await flushOfflineGroceryQueue()).toBe(0);
    expect(patch).not.toHaveBeenCalled();
    expect(getOfflineGroceryQueue()).toHaveLength(1);

    // A guest session flushes nothing either.
    useAuthStore.setState({ user: null, authedAt: null });
    expect(await flushOfflineGroceryQueue()).toBe(0);
    expect(patch).not.toHaveBeenCalled();
    expect(getOfflineGroceryQueue()).toHaveLength(1);

    // The owning account replays it.
    useAuthStore.setState({ user: makeUser('user-a'), authedAt: null });
    expect(await flushOfflineGroceryQueue()).toBe(1);
    expect(patch).toHaveBeenCalledTimes(1);
    expect(getOfflineGroceryQueue()).toHaveLength(0);
  });

  it('retains edits across 401/403 and replays after sign-in', async () => {
    queueOfflineGroceryUpdate('list-1', 'item-1', { checked: true });
    patch.mockRejectedValue({ response: { status: 401 } });
    await flushOfflineGroceryQueue();
    expect(getOfflineGroceryQueue()).toHaveLength(1);
    patch.mockRejectedValue({ response: { status: 403 } });
    await flushOfflineGroceryQueue();
    expect(getOfflineGroceryQueue()).toHaveLength(1);

    patch.mockResolvedValue({ data: {} });
    expect(await flushOfflineGroceryQueue()).toBe(1);
    expect(getOfflineGroceryQueue()).toHaveLength(0);
  });

  it('drops only 400/404/409 on replay', async () => {
    for (const status of [400, 409]) {
      queueOfflineGroceryUpdate('list-1', `item-${status}`, { checked: true });
      patch.mockRejectedValue({ response: { status } });
      await flushOfflineGroceryQueue();
      expect(getOfflineGroceryQueue()).toHaveLength(0);
    }
  });

  it('legacy unscoped entries are retained, never flushed blindly', async () => {
    localStorage.setItem(
      'mealmate_offline_grocery_queue',
      JSON.stringify([
        {
          id: 'legacy-1',
          listId: 'list-1',
          itemId: 'item-1',
          patch: { checked: true },
          timestamp: 1,
        },
      ])
    );
    expect(await flushOfflineGroceryQueue()).toBe(0);
    expect(patch).not.toHaveBeenCalled();
    expect(getOfflineGroceryQueue()).toHaveLength(1);

    // A new edit for the same item does not merge into the legacy
    // entry; it queues as this account's own entry and replays.
    queueOfflineGroceryUpdate('list-1', 'item-1', { quantity: 3 });
    expect(getOfflineGroceryQueue()).toHaveLength(2);
    expect(await flushOfflineGroceryQueue()).toBe(1);
    const remaining = getOfflineGroceryQueue();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.id).toBe('legacy-1');
  });

  it('sign-in triggers replay of that account’s queued edits', async () => {
    queueOfflineGroceryUpdate('list-1', 'item-1', { checked: true });
    useAuthStore.setState({ user: null, authedAt: null });

    const { unmount } = renderHook(() => useNetworkStatus());
    // Guest mount sends nothing.
    expect(patch).not.toHaveBeenCalled();

    useAuthStore.setState({ user: makeUser('user-a'), authedAt: null });
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(getOfflineGroceryQueue()).toHaveLength(0));
    unmount();
  });
});
