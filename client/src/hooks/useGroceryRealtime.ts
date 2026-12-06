import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/authStore';
import { getRealtimeSocket } from '@/lib/realtime';
import { groceryListQueryKey, groceryListsQueryKey } from '@/lib/accountScope';
import {
  evictCachedGroceryList,
  purgeQueuedGroceryPatches,
} from '@/lib/offlineSync';

/**
 * Live updates for one grocery list (server rooms: grocery:join/leave,
 * events grocery:updated/deleted). Mirrors useMealPlanRealtime: socket
 * pinned to the account, room rejoined on every reconnect, account
 * switch tears the old socket down (lib/realtime + identity-change
 * disconnect) and this effect re-runs for the new user.
 *
 * Refetches triggered here overlay queued offline patches in the
 * grocery queryFn, so a realtime update never overwrites queued edits.
 */
export function useGroceryRealtime(listId: string | undefined): void {
  const userId = useAuthStore((s) => s.user?.id);
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!listId || !userId) return;
    const s = getRealtimeSocket(userId);

    const join = () => s.emit('grocery:join', listId);
    const handleUpdate = () => {
      void queryClient.invalidateQueries({
        queryKey: groceryListQueryKey(userId, listId),
      });
      void queryClient.invalidateQueries({
        queryKey: groceryListsQueryKey(userId),
      });
    };
    const handleDelete = () => {
      evictCachedGroceryList(listId);
      purgeQueuedGroceryPatches(listId);
      queryClient.removeQueries({
        queryKey: groceryListQueryKey(userId, listId),
      });
      void queryClient.invalidateQueries({
        queryKey: groceryListsQueryKey(userId),
      });
    };

    if (s.connected) join();
    s.on('connect', join);
    s.on('grocery:updated', handleUpdate);
    s.on('grocery:deleted', handleDelete);

    return () => {
      if (s.connected) s.emit('grocery:leave', listId);
      s.off('connect', join);
      s.off('grocery:updated', handleUpdate);
      s.off('grocery:deleted', handleDelete);
    };
  }, [listId, userId, queryClient]);
}
