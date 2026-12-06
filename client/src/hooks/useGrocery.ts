import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { GroceryList, GroceryCategory, PantryItem } from '@/types';
import { useAuthStore } from '@/stores/authStore';
import {
  cacheGroceryList,
  getCachedGroceryList,
  isRetryableGroceryError,
  queueOfflineGroceryUpdate,
  retireSupersededQueuedFields,
} from '@/lib/offlineSync';

export function useGroceryLists(enabled = true) {
  return useQuery({
    queryKey: ['grocery'],
    enabled,
    queryFn: async (): Promise<GroceryList[]> => {
      const { data } = await api.get<{ items: GroceryList[] }>('/grocery');
      return data.items;
    },
  });
}

export function useGroceryList(id: string | undefined) {
  return useQuery({
    queryKey: ['grocery', id],
    enabled: Boolean(id),
    queryFn: async (): Promise<GroceryList> => {
      try {
        const { data } = await api.get<{ list: GroceryList }>(`/grocery/${id}`);
        cacheGroceryList(data.list);
        return data.list;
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
          if (cached) return cached;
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
        if (cached) return cached;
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
        cacheGroceryList(data.list);
        return data.list;
      } catch (err) {
        // Queue only retryable failures (network / 5xx / auth).
        // A permanent rejection (400/404/409) is thrown — queueing
        // it would replay a stale edit over newer state forever.
        // An auth failure queues under this account and replays
        // after sign-in instead of discarding the edit.
        if (!isRetryableGroceryError(err)) throw err;
        queueOfflineGroceryUpdate(listId, itemId, patch);
        const cached = getCachedGroceryList(listId);
        if (cached) return cached;
        throw err;
      }
    },
    // Optimistic update so checking a box feels instant.
    onMutate: async ({ listId, itemId, patch }) => {
      await qc.cancelQueries({ queryKey: ['grocery', listId] });
      const prev = qc.getQueryData<GroceryList>(['grocery', listId]);
      if (prev) {
        const updated: GroceryList = {
          ...prev,
          items: prev.items.map((it) =>
            it._id === itemId ? { ...it, ...patch } : it
          ),
        };
        qc.setQueryData<GroceryList>(['grocery', listId], updated);
        cacheGroceryList(updated);
      }
      return { prev };
    },
    onError: (_err, vars, context) => {
      // If truly offline, retain optimistic data rather than reverting
      if (typeof navigator !== 'undefined' && navigator.onLine && context?.prev) {
        qc.setQueryData(['grocery', vars.listId], context.prev);
        cacheGroceryList(context.prev);
      }
    },
    onSettled: (_data, _err, vars) => {
      if (typeof navigator === 'undefined' || navigator.onLine) {
        qc.invalidateQueries({ queryKey: ['grocery', vars.listId] });
      }
    },
  });
}

export function useSetAllGroceryItemsChecked() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      listId,
      checked,
    }: {
      listId: string;
      checked: boolean;
      /** Assessed In-pantry line ids, so the optimistic update mirrors
       * the server (which re-assesses) instead of checking them. */
      inPantryItemIds?: string[];
    }): Promise<GroceryList> => {
      const { data } = await api.patch<{ list: GroceryList }>(
        `/grocery/${listId}/items/bulk`,
        { checked }
      );
      cacheGroceryList(data.list);
      return data.list;
    },
    // Optimistic update so Select all / Deselect all feels instant.
    onMutate: async ({ listId, checked, inPantryItemIds }) => {
      await qc.cancelQueries({ queryKey: ['grocery', listId] });
      const prev = qc.getQueryData<GroceryList>(['grocery', listId]);
      if (prev) {
        const updated: GroceryList = {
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
        qc.setQueryData<GroceryList>(['grocery', listId], updated);
        cacheGroceryList(updated);
      }
      return { prev };
    },
    onError: (_err, vars, context) => {
      if (context?.prev) {
        qc.setQueryData(['grocery', vars.listId], context.prev);
        // The optimistic update also wrote the offline cache; restore
        // it too, or a failed refetch would serve the rejected
        // checkmarks from cache.
        cacheGroceryList(context.prev);
      }
    },
    onSettled: (_data, _err, vars) => {
      qc.invalidateQueries({ queryKey: ['grocery', vars.listId] });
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
    onSuccess: () => qc.invalidateQueries({ queryKey: ['grocery'] }),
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
  const user = useAuthStore((s) => s.user);

  return useMutation({
    mutationFn: async (listId: string): Promise<TransferToPantryResult> => {
      const { data } = await api.post<TransferToPantryResult>(
        `/grocery/${listId}/transfer-to-pantry`
      );
      return data;
    },
    onSuccess: (data, listId) => {
      if (user && data.pantry) {
        setUser({ ...user, pantry: data.pantry });
      }
      qc.invalidateQueries({ queryKey: ['grocery', listId] });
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
      cacheGroceryList(data.list);
      return data.list;
    },
    onSettled: (_data, _err, vars) => {
      qc.invalidateQueries({ queryKey: ['grocery', vars.listId] });
    },
  });
}
