import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { GroceryList, GroceryCategory, PantryItem } from '@/types';
import { useAuthStore } from '@/stores/authStore';
import {
  applyQueuedGroceryPatches,
  cacheGroceryList,
  evictCachedGroceryList,
  getCachedGroceryList,
  isRetryableGroceryError,
  purgeQueuedGroceryPatches,
  queueOfflineGroceryUpdate,
  retireSupersededQueuedFields,
} from '@/lib/offlineSync';
import { groceryListQueryKey, groceryListsQueryKey } from '@/lib/accountScope';

function currentUserId(): string | undefined {
  return useAuthStore.getState().user?.id;
}

/**
 * Field-level optimistic rollback: revert only the fields this mutation
 * touched, and only where the current value is still the optimistic one.
 * Restoring the whole previous list would clobber edits that landed
 * meanwhile (another item toggled, a queued offline patch, a realtime
 * refetch).
 */
export function rollbackGroceryFields(
  current: GroceryList,
  prev: GroceryList,
  optimistic: GroceryList,
  itemIds: Set<string>,
  fields: string[]
): GroceryList {
  const prevById = new Map(prev.items.map((it) => [it._id, it]));
  const optById = new Map(optimistic.items.map((it) => [it._id, it]));
  return {
    ...current,
    items: current.items.map((it) => {
      if (!itemIds.has(it._id)) return it;
      const prevItem = prevById.get(it._id);
      const optItem = optById.get(it._id);
      if (!prevItem || !optItem) return it;
      const next = { ...it } as Record<string, unknown>;
      const prevRec = prevItem as unknown as Record<string, unknown>;
      const optRec = optItem as unknown as Record<string, unknown>;
      const curRec = it as unknown as Record<string, unknown>;
      for (const field of fields) {
        if (curRec[field] === optRec[field]) next[field] = prevRec[field];
      }
      return next as unknown as typeof it;
    }),
  };
}

export function useGroceryLists(enabled = true) {
  const userId = useAuthStore((s) => s.user?.id);
  return useQuery({
    queryKey: groceryListsQueryKey(userId),
    enabled,
    queryFn: async (): Promise<GroceryList[]> => {
      const { data } = await api.get<{ items: GroceryList[] }>('/grocery');
      // Queued offline edits overlay the server copy (see below).
      return data.items.map((list) => applyQueuedGroceryPatches(list, userId));
    },
  });
}

export function useGroceryList(id: string | undefined) {
  const userId = useAuthStore((s) => s.user?.id);
  return useQuery({
    queryKey: groceryListQueryKey(userId, id),
    enabled: Boolean(id),
    queryFn: async (): Promise<GroceryList> => {
      try {
        const { data } = await api.get<{ list: GroceryList }>(`/grocery/${id}`);
        // A refetch must not overwrite queued offline edits in the
        // UI/cache: overlay this account's queued patches on top of
        // the (older) server copy until they flush.
        const overlaid = applyQueuedGroceryPatches(data.list, userId);
        cacheGroceryList(overlaid);
        return overlaid;
      } catch (err) {
        // Serve the cache ONLY on a connectivity failure (no response at
        // all). A response error — 401/403/404 — means the server answered
        // and this account does not have this list, so a cached copy (e.g.
        // from a previous account) must never be served instead.
        const hasResponse =
          err !== null &&
          typeof err === 'object' &&
          'response' in err &&
          (err as { response?: unknown }).response !== undefined &&
          (err as { response?: unknown }).response !== null;
        if (!hasResponse && id) {
          const cached = getCachedGroceryList(id);
          if (cached) return applyQueuedGroceryPatches(cached, userId);
        }
        throw err;
      }
    },
  });
}

export interface UpdateGroceryItemInput {
  listId: string;
  itemId: string;
  patch: {
    checked?: boolean;
    quantity?: number;
    unit?: string;
    category?: GroceryCategory;
    portions?: number;
  };
}

export function useUpdateGroceryItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ listId, itemId, patch }: UpdateGroceryItemInput): Promise<GroceryList> => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        queueOfflineGroceryUpdate(listId, itemId, patch);
        const cached = getCachedGroceryList(listId);
        if (cached) return applyQueuedGroceryPatches(cached);
      }
      try {
        const { data } = await api.patch<{ list: GroceryList }>(`/grocery/${listId}/items`, {
          itemId,
          ...patch,
        });
        // This write is newer than anything queued for the item:
        // retire the queued fields it supersedes so replay cannot
        // overwrite it with the older value.
        retireSupersededQueuedFields(listId, itemId, patch);
        const overlaid = applyQueuedGroceryPatches(data.list);
        cacheGroceryList(overlaid);
        return overlaid;
      } catch (err) {
        // Queue only retryable failures (network / 5xx / auth).
        // A permanent rejection (400/404/409) is thrown — queueing
        // it would replay a stale edit over newer state forever.
        // An auth failure queues under this account and replays
        // after sign-in instead of discarding the edit.
        if (!isRetryableGroceryError(err)) throw err;
        queueOfflineGroceryUpdate(listId, itemId, patch);
        const cached = getCachedGroceryList(listId);
        if (cached) return applyQueuedGroceryPatches(cached);
        throw err;
      }
    },
    // Optimistic update so checking a box feels instant.
    onMutate: async ({ listId, itemId, patch }) => {
      const key = groceryListQueryKey(currentUserId(), listId);
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<GroceryList>(key);
      let optimistic: GroceryList | undefined;
      if (prev) {
        optimistic = {
          ...prev,
          items: prev.items.map((it) =>
            it._id === itemId ? { ...it, ...patch } : it
          ),
        };
        qc.setQueryData<GroceryList>(key, optimistic);
        cacheGroceryList(optimistic);
      }
      return { prev, optimistic, key };
    },
    onError: (_err, vars, context) => {
      // If truly offline, retain optimistic data rather than reverting
      if (
        typeof navigator !== 'undefined' &&
        navigator.onLine &&
        context?.prev &&
        context.optimistic
      ) {
        const current = qc.getQueryData<GroceryList>(context.key);
        if (current) {
          const rolled = rollbackGroceryFields(
            current,
            context.prev,
            context.optimistic,
            new Set([vars.itemId]),
            Object.keys(vars.patch)
          );
          qc.setQueryData(context.key, rolled);
          cacheGroceryList(rolled);
        }
      }
    },
    onSettled: (_data, _err, vars) => {
      if (typeof navigator === 'undefined' || navigator.onLine) {
        qc.invalidateQueries({
          queryKey: groceryListQueryKey(currentUserId(), vars.listId),
        });
      }
    },
  });
}

export interface SetAllGroceryItemsCheckedInput {
  listId: string;
  checked: boolean;
  /** Assessed In-pantry line ids, so the optimistic update mirrors
   * the server (which re-assesses) instead of checking them. */
  inPantryItemIds?: string[];
}

export function useSetAllGroceryItemsChecked() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      listId,
      checked,
      inPantryItemIds,
    }: SetAllGroceryItemsCheckedInput): Promise<GroceryList> => {
      // Items this bulk write actually changes, from the cached list:
      // select-all skips In pantry lines, deselect-all clears all.
      const known = getCachedGroceryList(listId);
      const affected = (known?.items ?? []).filter((it) =>
        checked
          ? !(inPantryItemIds ? inPantryItemIds.includes(it._id) : it.inPantry)
          : true
      );
      const queueBulkAsItemPatches = (): GroceryList | null => {
        // Offline / retryable failure: queue the bulk change as
        // per-item checked patches so it replays through the normal
        // offline queue instead of being lost.
        for (const it of affected) {
          queueOfflineGroceryUpdate(listId, it._id, { checked });
        }
        const cached = getCachedGroceryList(listId);
        return cached ? applyQueuedGroceryPatches(cached) : null;
      };
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        const queued = queueBulkAsItemPatches();
        if (queued) return queued;
      }
      try {
        const { data } = await api.patch<{ list: GroceryList }>(
          `/grocery/${listId}/items/bulk`,
          { checked }
        );
        // The bulk write is newer than any queued checked patch for
        // these items: retire those fields so replay cannot undo it.
        // Other queued fields (quantity etc.) are preserved.
        for (const it of data.list.items) {
          retireSupersededQueuedFields(listId, it._id, { checked: it.checked });
        }
        const overlaid = applyQueuedGroceryPatches(data.list);
        cacheGroceryList(overlaid);
        return overlaid;
      } catch (err) {
        if (!isRetryableGroceryError(err)) throw err;
        const queued = queueBulkAsItemPatches();
        if (queued) return queued;
        throw err;
      }
    },
    // Optimistic update so Select all / Deselect all feels instant.
    onMutate: async ({ listId, checked, inPantryItemIds }) => {
      const key = groceryListQueryKey(currentUserId(), listId);
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<GroceryList>(key);
      let optimistic: GroceryList | undefined;
      if (prev) {
        optimistic = {
          ...prev,
          items: prev.items.map((it) => ({
            ...it,
            // Mirror the server: select-all skips In pantry lines
            // (assessed ids when given, else the stored badge);
            // deselect-all clears everything.
            checked: checked
              ? !(inPantryItemIds
                  ? inPantryItemIds.includes(it._id)
                  : it.inPantry)
              : false,
          })),
        };
        qc.setQueryData<GroceryList>(key, optimistic);
        cacheGroceryList(optimistic);
      }
      return { prev, optimistic, key };
    },
    onError: (_err, _vars, context) => {
      if (context?.prev && context.optimistic) {
        // Field-level rollback (checked only), in both caches: the
        // optimistic update also wrote the offline cache, and a failed
        // refetch must not serve the rejected checkmarks from it.
        const current = qc.getQueryData<GroceryList>(context.key);
        if (current) {
          const rolled = rollbackGroceryFields(
            current,
            context.prev,
            context.optimistic,
            new Set(context.prev.items.map((it) => it._id)),
            ['checked']
          );
          qc.setQueryData(context.key, rolled);
          cacheGroceryList(rolled);
        }
      }
    },
    onSettled: (_data, _err, vars) => {
      qc.invalidateQueries({
        queryKey: groceryListQueryKey(currentUserId(), vars.listId),
      });
    },
  });
}

export function useDeleteGroceryList() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      await api.delete(`/grocery/${id}`);
      return id;
    },
    onSuccess: (id) => {
      // Evict the cached copy and retire queued patches for the
      // deleted list so neither can resurrect it offline/replay.
      evictCachedGroceryList(id);
      purgeQueuedGroceryPatches(id);
      qc.removeQueries({ queryKey: groceryListQueryKey(currentUserId(), id) });
      void qc.invalidateQueries({ queryKey: ['grocery'] });
    },
  });
}

export interface TransferToPantryResult {
  message: string;
  count: number;
  pantry: PantryItem[];
}

export function useTransferToPantry() {
  const qc = useQueryClient();
  const setUser = useAuthStore((s) => s.setUser);

  return useMutation({
    // Transfer is NOT queued offline: it merges into the server pantry
    // and removes the transferred lines, which the per-item patch queue
    // cannot represent. Offline it fails visibly and queued checked
    // patches are retained (purge below runs only on success).
    mutationFn: async (
      input: string | { listId: string; itemIds?: string[] }
    ): Promise<TransferToPantryResult & { listId: string; itemIds?: string[] }> => {
      const listId = typeof input === 'string' ? input : input.listId;
      const itemIds = typeof input === 'string' ? undefined : input.itemIds;
      const { data } = await api.post<TransferToPantryResult>(
        `/grocery/${listId}/transfer-to-pantry`
      );
      return { ...data, listId, itemIds };
    },
    onMutate: () => ({ userId: currentUserId() }),
    onSuccess: (data, _vars, context) => {
      // Only adopt the returned pantry if the account did not switch
      // while the transfer was in flight.
      const latest = useAuthStore.getState().user;
      if (latest && latest.id === context?.userId && data.pantry) {
        setUser({ ...latest, pantry: data.pantry });
      }
      // Transferred lines are gone server-side: retire their queued
      // patches so replay cannot resurrect them. Without explicit ids,
      // retire queued checked patches for the list (the transferred
      // set is exactly the checked lines).
      if (data.itemIds && data.itemIds.length > 0) {
        purgeQueuedGroceryPatches(data.listId, new Set(data.itemIds));
      }
      qc.invalidateQueries({
        queryKey: groceryListQueryKey(currentUserId(), data.listId),
      });
      qc.invalidateQueries({ queryKey: ['profile'] });
    },
  });
}

export function useAddGroceryItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      listId,
      ingredient,
      quantity,
      unit,
    }: {
      listId: string;
      ingredient: string;
      quantity?: number;
      unit?: string;
    }): Promise<GroceryList> => {
      const { data } = await api.post<{ list: GroceryList }>(`/grocery/${listId}/items`, {
        ingredient,
        quantity,
        unit,
      });
      const overlaid = applyQueuedGroceryPatches(data.list);
      cacheGroceryList(overlaid);
      return overlaid;
    },
    onSettled: (_data, _err, vars) => {
      qc.invalidateQueries({
        queryKey: groceryListQueryKey(currentUserId(), vars.listId),
      });
    },
  });
}
