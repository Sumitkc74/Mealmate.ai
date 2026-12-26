import { useState, useEffect, useCallback, useRef } from 'react';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import {
  GROCERY_CACHE_PREFIX,
  clearGroceryCache,
  isAccountStillCurrent,
} from '@/lib/accountScope';
import { queryClient } from '@/lib/queryClient';
import { publishUserNotice } from '@/lib/userNotices';
import type { GroceryList } from '@/types';

export { clearGroceryCache };

export interface PendingGroceryUpdate {
  id: string;
  /**
   * Account that made the edit. Replay only ever sends an entry while
   * that same account is signed in, so a queued edit can never be
   * flushed as (or discarded by) another account or a guest session.
   * Absent on legacy entries queued before scoping existed: those are
   * retained, never flushed blindly.
   */
  userId?: string;
  listId: string;
  itemId: string;
  patch: { checked?: boolean; quantity?: number; unit?: string; category?: string; portions?: number };
  timestamp: number;
}

const QUEUE_KEY = 'mealmate_offline_grocery_queue';
const CACHE_PREFIX = GROCERY_CACHE_PREFIX;
/** Cached lists older than this are evicted instead of served offline. */
export const GROCERY_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const GUEST_SCOPE = 'guest';

let idCounter = 0;

/**
 * Unique id for a queued edit. crypto.randomUUID() is the codebase's
 * established pattern (see guestStore.newGuestId); the counter + timestamp
 * fallback keeps ids unique even where randomUUID is unavailable or two
 * enqueues land in the same millisecond.
 */
export function newPendingUpdateId(): string {
  idCounter += 1;
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `pending-${Date.now().toString(36)}-${idCounter}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

/**
 * Scope for the grocery cache key: the signed-in user's id, or 'guest'
 * when nobody is signed in. Scoping by account means one account's cached
 * list can never be read as another account's (previously the key was the
 * list id alone, so after an account switch a stale cached copy of the
 * previous account's list could be served).
 */
function cacheScope(): string {
  return useAuthStore.getState().user?.id ?? GUEST_SCOPE;
}

function cacheKey(listId: string): string {
  return `${CACHE_PREFIX}${cacheScope()}:${listId}`;
}

function isPendingUpdate(value: unknown): value is PendingGroceryUpdate {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.id === 'string' &&
    entry.id.length > 0 &&
    (entry.userId === undefined || typeof entry.userId === 'string') &&
    typeof entry.listId === 'string' &&
    entry.listId.length > 0 &&
    typeof entry.itemId === 'string' &&
    entry.itemId.length > 0 &&
    !!entry.patch &&
    typeof entry.patch === 'object' &&
    !Array.isArray(entry.patch) &&
    typeof entry.timestamp === 'number' &&
    Number.isFinite(entry.timestamp)
  );
}

export function getOfflineGroceryQueue(): PendingGroceryUpdate[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    // Corrupted/foreign storage (partial write, older shape, manual
    // edit) must never crash replay or wedge the queue forever:
    // keep the well-formed entries, drop the rest.
    return Array.isArray(parsed) ? parsed.filter(isPendingUpdate) : [];
  } catch {
    return [];
  }
}

export const OFFLINE_QUEUE_CHANGED_EVENT = 'mealmate:offline-queue-changed';

export function saveOfflineGroceryQueue(queue: PendingGroceryUpdate[]): void {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  } catch (err) {
    console.error('Failed to save offline grocery queue', err);
    publishUserNotice(
      'A grocery edit could not be saved for offline sync in this browser.',
      'error'
    );
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(OFFLINE_QUEUE_CHANGED_EVENT));
  }
}

/** Queued edits belonging to the signed-in account (what will replay). */
export function pendingOfflineCountForCurrentUser(): number {
  const userId = useAuthStore.getState().user?.id;
  if (!userId) return 0;
  return getOfflineGroceryQueue().filter((entry) => entry.userId === userId)
    .length;
}

type GroceryPatch = PendingGroceryUpdate['patch'];

/**
 * Only a permanent rejection of the edit itself is dropped: 400
 * (invalid), 404 (list/item gone), 409 (conflict). Everything else
 * is worth replaying — connectivity failures, server errors, and
 * auth failures (401/403: the session expired or the account signed
 * out; the edit is retained and replayed once that account is
 * authenticated again, never discarded for an auth failure).
 */
const PERMANENT_REJECTION_STATUSES = new Set([400, 404, 409]);

export function isRetryableGroceryError(err: unknown): boolean {
  const status = (err as { response?: { status?: unknown } } | null)?.response
    ?.status;
  if (typeof status !== 'number') return true; // no response: network
  return !PERMANENT_REJECTION_STATUSES.has(status);
}

/**
 * A newer write for the same item just succeeded: retire the queued
 * fields it supersedes so replay cannot apply the older value last.
 * Unrelated queued fields for the item are preserved (with a fresh
 * id, so an in-flight flush removing the old id cannot delete them).
 */
export function retireSupersededQueuedFields(
  listId: string,
  itemId: string,
  patch: GroceryPatch
): void {
  const queue = getOfflineGroceryQueue();
  const userId = useAuthStore.getState().user?.id;
  // If the account switched while the superseding write was in flight,
  // that write may have landed on the other account: retiring this
  // account's queued fields would lose them. Retain for replay instead.
  if (userId && !isAccountStillCurrent(userId, userId)) return;
  let changed = false;
  const next: PendingGroceryUpdate[] = [];
  for (const entry of queue) {
    // Only this account's entries are superseded by its newer write;
    // another account's (or a legacy unscoped) entry is left alone.
    if (
      entry.userId !== userId ||
      entry.listId !== listId ||
      entry.itemId !== itemId
    ) {
      next.push(entry);
      continue;
    }
    const remaining = { ...entry.patch };
    for (const key of Object.keys(patch) as (keyof GroceryPatch)[]) {
      if (key in remaining) {
        delete remaining[key];
        changed = true;
      }
    }
    if (Object.keys(remaining).length > 0) {
      next.push({ ...entry, id: newPendingUpdateId(), patch: remaining });
    } else {
      changed = true;
    }
  }
  if (changed) saveOfflineGroceryQueue(next);
}

export function queueOfflineGroceryUpdate(
  listId: string,
  itemId: string,
  patch: { checked?: boolean; quantity?: number; unit?: string; category?: string; portions?: number }
): void {
  const queue = getOfflineGroceryQueue();
  const userId = useAuthStore.getState().user?.id;
  // If an update for the same itemId is already in queue FOR THIS
  // ACCOUNT, merge patch. The merged entry MUST get a fresh id: the
  // old entry may be mid-flush, and the flush removes entries by id
  // once their PATCH succeeds — if the merge kept the old id,
  // removing the synced old id would delete the newer merged patch
  // that was never sent.
  const existingIdx = queue.findIndex(
    (q) => q.userId === userId && q.listId === listId && q.itemId === itemId
  );
  if (existingIdx >= 0) {
    queue[existingIdx] = {
      ...queue[existingIdx]!,
      id: newPendingUpdateId(),
      patch: { ...queue[existingIdx]!.patch, ...patch },
      timestamp: Date.now(),
    };
  } else {
    queue.push({
      id: newPendingUpdateId(),
      userId,
      listId,
      itemId,
      patch,
      timestamp: Date.now(),
    });
  }
  saveOfflineGroceryQueue(queue);

  // Also update local cached list if available
  const cached = getCachedGroceryList(listId);
  if (cached) {
    cached.items = cached.items.map((it) =>
      it._id === itemId ? ({ ...it, ...patch } as typeof it) : it
    );
    cacheGroceryList(cached);
  }
}

export function cacheGroceryList(list: GroceryList): void {
  try {
    localStorage.setItem(
      cacheKey(list.id),
      JSON.stringify({ cachedAt: Date.now(), list })
    );
  } catch (err) {
    console.warn('Could not cache grocery list in localStorage', err);
  }
}

export function getCachedGroceryList(listId: string): GroceryList | null {
  try {
    const key = cacheKey(listId);
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as
      | { cachedAt?: unknown; list?: GroceryList }
      | GroceryList;
    // Legacy entries (bare list, no timestamp) and expired entries are
    // evicted, never served: their age/account provenance is unprovable.
    const cachedAt = (parsed as { cachedAt?: unknown }).cachedAt;
    const list = (parsed as { list?: GroceryList }).list;
    if (
      typeof cachedAt !== 'number' ||
      !list ||
      Date.now() - cachedAt > GROCERY_CACHE_TTL_MS
    ) {
      localStorage.removeItem(key);
      return null;
    }
    return list;
  } catch {
    return null;
  }
}

/** Evict one list's cached copy (current account scope) — on delete. */
export function evictCachedGroceryList(listId: string): void {
  try {
    localStorage.removeItem(cacheKey(listId));
  } catch {
    // Storage unavailable: nothing cached to evict.
  }
}

/**
 * Overlay this account's queued offline patches onto a freshly fetched
 * list. A refetch must never overwrite queued edits in the UI/cache:
 * the server copy predates them, so the queued values win until flush.
 */
export function applyQueuedGroceryPatches(
  list: GroceryList,
  userId: string | undefined = useAuthStore.getState().user?.id
): GroceryList {
  const queued = getOfflineGroceryQueue().filter(
    (entry) => entry.userId === userId && entry.listId === list.id
  );
  if (queued.length === 0) return list;
  const patchByItem = new Map<string, GroceryPatch>();
  for (const entry of queued) {
    patchByItem.set(entry.itemId, {
      ...patchByItem.get(entry.itemId),
      ...entry.patch,
    });
  }
  return {
    ...list,
    items: list.items.map((it) => {
      const patch = patchByItem.get(it._id);
      return patch ? ({ ...it, ...patch } as typeof it) : it;
    }),
  };
}

/**
 * Drop queued patches for a list (or specific items of it) belonging to
 * the current tab identity only — transfer/delete retire them so replay
 * cannot resurrect removed items, without touching another account's
 * queued edits for a coincidentally identical list id.
 */
export function purgeQueuedGroceryPatches(
  listId: string,
  itemIds?: Set<string>
): void {
  const userId = useAuthStore.getState().user?.id;
  const queue = getOfflineGroceryQueue();
  const kept = queue.filter(
    (entry) =>
      // Legacy unscoped entries for this exact list are retired too:
      // the list/item is gone, so they can never replay usefully.
      (entry.userId !== undefined && entry.userId !== userId) ||
      entry.listId !== listId ||
      (itemIds !== undefined && !itemIds.has(entry.itemId))
  );
  if (kept.length !== queue.length) saveOfflineGroceryQueue(kept);
}

/**
 * Shared in-flight flush promise: two concurrent flushes for the same
 * account (e.g. a mount sync racing an online-event sync) share one
 * pass instead of each snapshotting the queue and clobbering the
 * other's removals. A flush requested after an account change
 * (guest mount pass still in flight when sign-in lands) chains a
 * fresh pass for the new account instead of sharing the old one.
 */
let flushInFlight: Promise<number> | null = null;
let flushInFlightUserId: string | undefined;

export function flushOfflineGroceryQueue(): Promise<number> {
  const userId = useAuthStore.getState().user?.id;
  if (flushInFlight) {
    if (flushInFlightUserId === userId) return flushInFlight;
    return flushInFlight.then(
      () => flushOfflineGroceryQueue(),
      () => flushOfflineGroceryQueue()
    );
  }
  flushInFlightUserId = userId;
  flushInFlight = runFlushOfflineGroceryQueue(userId).finally(() => {
    flushInFlight = null;
    flushInFlightUserId = undefined;
  });
  return flushInFlight;
}

async function runFlushOfflineGroceryQueue(
  userId: string | undefined
): Promise<number> {
  // Replay only the signed-in account's own entries. Another
  // account's edits stay queued for that account, legacy unscoped
  // entries are retained and never flushed blindly, and a guest
  // session flushes nothing — so an expired session or account
  // switch can never discard a valid edit via a 401/404.
  if (!userId) return 0;
  let synced = 0;
  let rejectedCount = 0;
  // Ids attempted in this flush call. A failed entry stays queued for a
  // later trigger and must NOT be retried in a tight loop within this call.
  const attempted = new Set<string>();

  // Loop: entries enqueued while a pass is awaiting PATCHes are picked up
  // by the next pass, so nothing waits for the next mount / online event.
  // Entries that arrived during a pass have new ids (a merge mints a fresh
  // id), so they are never mistaken for the entry that just synced.
  for (;;) {
    if (!isAccountStillCurrent(userId, useAuthStore.getState().user?.id)) break;
    const pending = getOfflineGroceryQueue().filter(
      (item) => item.userId === userId && !attempted.has(item.id)
    );
    if (pending.length === 0) break;

    const syncedIds = new Set<string>();
    for (const item of pending) {
      // Pinned to the starting account: if the account changed (this
      // tab or another) since the flush began, stop before sending
      // anything else — the remaining entries stay queued for their
      // owning account and are never written as the new account.
      if (!isAccountStillCurrent(userId, useAuthStore.getState().user?.id)) {
        break;
      }
      attempted.add(item.id);
      try {
        await api.patch(`/grocery/${item.listId}/items`, {
          itemId: item.itemId,
          ...item.patch,
        });
        if (!isAccountStillCurrent(userId, useAuthStore.getState().user?.id)) {
          // The account switched while this PATCH was in flight, so it
          // may have landed on the other account. Retain the entry:
          // replaying the same patch as the owning account later is
          // idempotent, discarding it could lose the edit entirely.
          break;
        }
        synced++;
        syncedIds.add(item.id);
      } catch (err) {
        if (!isAccountStillCurrent(userId, useAuthStore.getState().user?.id)) {
          // A rejection under the new account (e.g. its 404) must not
          // drop the starting account's entry.
          break;
        }
        if (!isRetryableGroceryError(err)) {
          // Permanent rejection (400/404/409 only): drop it instead
          // of retrying on every flush forever. Auth failures
          // (401/403) retain the entry for after sign-in. The user is
          // told the edit was reverted — never a silent revert — and
          // grocery queries refetch below so the UI matches the server.
          syncedIds.add(item.id);
          rejectedCount += 1;
          publishUserNotice(
            'A queued grocery edit was rejected by the server and has been reverted.',
            'error'
          );
        } else {
          console.warn('Failed to sync offline item, will retry later:', item, err);
        }
      }
    }

    // Remove ONLY the entries that synced, from the CURRENT stored queue —
    // never overwrite the stored queue with this pass's snapshot, or an
    // edit enqueued during the awaits would be erased.
    if (syncedIds.size > 0) {
      const current = getOfflineGroceryQueue();
      saveOfflineGroceryQueue(current.filter((item) => !syncedIds.has(item.id)));
    }
  }

  if (rejectedCount > 0) {
    void queryClient.invalidateQueries({ queryKey: ['grocery'] });
  }
  return synced;
}

/** Backoff for the offline-queue retry timer (ms), capped at the last. */
export const OFFLINE_RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000];

export function useNetworkStatus() {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' && 'onLine' in navigator ? navigator.onLine : true
  );
  const [pendingCount, setPendingCount] = useState<number>(() => pendingOfflineCountForCurrentUser());
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [lastSyncCount, setLastSyncCount] = useState<number | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryAttempt = useRef(0);

  const sync = useCallback(async (): Promise<void> => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    setIsSyncing(true);
    try {
      const count = await flushOfflineGroceryQueue();
      const queue = getOfflineGroceryQueue();
      setPendingCount(pendingOfflineCountForCurrentUser());
      if (count > 0) {
        setLastSyncCount(count);
        setTimeout(() => setLastSyncCount(null), 4000);
        // The server now holds the flushed edits: refetch grocery
        // queries so the UI/cache converge on server state (any
        // still-queued patches are overlaid back on by the queryFn).
        void queryClient.invalidateQueries({ queryKey: ['grocery'] });
      }
      // Retry timer: entries for the current account that are still
      // queued after a flush (5xx / transient failure while "online")
      // must not wait for the next mount/online event. Back off so a
      // down server is not hammered; reset once the queue drains.
      const userId = useAuthStore.getState().user?.id;
      const stillPending = userId
        ? queue.some((entry) => entry.userId === userId)
        : false;
      if (retryTimer.current) {
        clearTimeout(retryTimer.current);
        retryTimer.current = null;
      }
      if (stillPending) {
        const delay =
          OFFLINE_RETRY_DELAYS_MS[
            Math.min(retryAttempt.current, OFFLINE_RETRY_DELAYS_MS.length - 1)
          ]!;
        retryAttempt.current += 1;
        retryTimer.current = setTimeout(() => {
          retryTimer.current = null;
          void sync();
        }, delay);
      } else {
        retryAttempt.current = 0;
      }
    } finally {
      setIsSyncing(false);
    }
  }, []);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      retryAttempt.current = 0;
      void sync();
    };
    const handleOffline = () => {
      setIsOnline(false);
      if (retryTimer.current) {
        clearTimeout(retryTimer.current);
        retryTimer.current = null;
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    const handleQueueChanged = () =>
      setPendingCount(pendingOfflineCountForCurrentUser());
    window.addEventListener(OFFLINE_QUEUE_CHANGED_EVENT, handleQueueChanged);
    window.addEventListener('storage', handleQueueChanged);

    // Sign-in (or account switch) is a flush trigger: entries queued
    // by that account before sign-out replay now that it is
    // authenticated again. A guest mount flushes nothing.
    const unsubscribe = useAuthStore.subscribe((state, prev) => {
      setPendingCount(pendingOfflineCountForCurrentUser());
      if (state.user?.id && state.user.id !== prev.user?.id) {
        retryAttempt.current = 0;
        void sync();
      }
    });

    // Initial sync check on mount if online and has pending
    if (navigator.onLine && getOfflineGroceryQueue().length > 0) {
      void sync();
    }

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener(OFFLINE_QUEUE_CHANGED_EVENT, handleQueueChanged);
      window.removeEventListener('storage', handleQueueChanged);
      unsubscribe();
      if (retryTimer.current) clearTimeout(retryTimer.current);
    };
  }, [sync]);

  const recordOfflineUpdate = (
    listId: string,
    itemId: string,
    patch: { checked?: boolean; quantity?: number; unit?: string; portions?: number }
  ) => {
    queueOfflineGroceryUpdate(listId, itemId, patch);
    setPendingCount(pendingOfflineCountForCurrentUser());
  };

  return {
    isOnline,
    pendingCount,
    isSyncing,
    lastSyncCount,
    sync,
    recordOfflineUpdate,
  };
}
