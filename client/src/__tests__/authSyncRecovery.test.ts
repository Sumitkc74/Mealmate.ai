import { describe, it, expect, beforeEach, vi } from 'vitest';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import {
  applyQueuedGroceryPatches,
  flushOfflineGroceryQueue,
  getCachedGroceryList,
  getOfflineGroceryQueue,
  pendingOfflineCountForCurrentUser,
  queueOfflineGroceryUpdate,
  saveOfflineGroceryQueue,
} from '@/lib/offlineSync';
import type { GroceryList, User } from '@/types';

/**
 * Recovery validation for authenticated sync / offline queue, beyond
 * the narrative in authSyncDemo.test.ts: corrupted local storage,
 * queue survival across a reload, and queued edits staying visible
 * on a refetched list until they sync. Only HTTP is mocked.
 */

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const patch = api.patch as unknown as ReturnType<typeof vi.fn>;
const QUEUE_KEY = 'mealmate_offline_grocery_queue';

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

beforeEach(() => {
  localStorage.clear();
  patch.mockReset();
  useAuthStore.setState({ user: makeUser('user-a') });
});

describe('offline queue recovery', () => {
  it('survives a reload: queued edit is still there and replays once', async () => {
    queueOfflineGroceryUpdate('g1', 'i1', { checked: true });
    // Simulate reload: nothing in memory carries over except storage.
    const reloaded = getOfflineGroceryQueue();
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0]).toMatchObject({
      userId: 'user-a',
      listId: 'g1',
      itemId: 'i1',
      patch: { checked: true },
    });
    patch.mockResolvedValue({ data: {} });
    await expect(flushOfflineGroceryQueue()).resolves.toBe(1);
    expect(patch).toHaveBeenCalledTimes(1);
    expect(getOfflineGroceryQueue()).toEqual([]);
  });

  it('corrupted queue JSON reads as empty instead of crashing replay', async () => {
    localStorage.setItem(QUEUE_KEY, '{not json');
    expect(getOfflineGroceryQueue()).toEqual([]);
    await expect(flushOfflineGroceryQueue()).resolves.toBe(0);
    expect(patch).not.toHaveBeenCalled();
  });

  it('non-array queue storage reads as empty', () => {
    localStorage.setItem(QUEUE_KEY, JSON.stringify({ nope: true }));
    expect(getOfflineGroceryQueue()).toEqual([]);
    expect(pendingOfflineCountForCurrentUser()).toBe(0);
  });

  it('malformed entries are dropped, well-formed ones still replay', async () => {
    saveOfflineGroceryQueue([
      { id: 'bad', listId: 'g1' },
      null,
      'junk',
      {
        id: 'good',
        userId: 'user-a',
        listId: 'g1',
        itemId: 'i1',
        patch: { checked: true },
        timestamp: Date.now(),
      },
    ] as never[]);
    expect(getOfflineGroceryQueue()).toHaveLength(1);
    patch.mockResolvedValue({ data: {} });
    await expect(flushOfflineGroceryQueue()).resolves.toBe(1);
    expect(patch).toHaveBeenCalledWith('/grocery/g1/items', {
      itemId: 'i1',
      checked: true,
    });
    expect(getOfflineGroceryQueue()).toEqual([]);
  });

  it('queued edit overlays a refetched server list until it syncs', () => {
    queueOfflineGroceryUpdate('g1', 'i1', { checked: true });
    const serverList = {
      id: 'g1',
      user: 'user-a',
      mealPlan: 'p1',
      items: [
        { _id: 'i1', ingredient: 'tomato', category: 'produce', checked: false, quantity: 1 },
        { _id: 'i2', ingredient: 'rice', category: 'pantry', checked: false, quantity: 1 },
      ],
    } as unknown as GroceryList;
    const shown = applyQueuedGroceryPatches(serverList);
    expect(shown.items[0]?.checked).toBe(true);
    expect(shown.items[1]?.checked).toBe(false);
    // Another account's view is not overlaid with this account's edit.
    const other = applyQueuedGroceryPatches(serverList, 'user-b');
    expect(other.items[0]?.checked).toBe(false);
  });

  it('corrupted cached list is evicted, never served', () => {
    localStorage.setItem(
      'mealmate_grocery_cache_user-a:g1',
      JSON.stringify({ cachedAt: 'yesterday', list: { id: 'g1' } })
    );
    expect(getCachedGroceryList('g1')).toBeNull();
  });
});
