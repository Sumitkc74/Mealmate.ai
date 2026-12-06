import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/authStore';
import { getRealtimeSocket } from '@/lib/realtime';
import { mealPlanQueryKey, mealPlansQueryKey } from '@/lib/accountScope';

/**
 * Subscribe the current user to live updates for a meal plan. Whenever
 * another client edits the same plan, the account-scoped React Query
 * caches for that plan / plan list / groceries / nutrition are
 * invalidated so the UI refreshes automatically.
 *
 * The socket is pinned to the account (lib/realtime): an account switch
 * disconnects it and this effect re-runs with the new user id, opening a
 * fresh handshake under the new cookie. Rooms are (re)joined on every
 * 'connect', so a reconnect after a drop rejoins instead of silently
 * missing updates.
 */
export function useMealPlanRealtime(mealPlanId: string | undefined): void {
  const userId = useAuthStore((s) => s.user?.id);
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!mealPlanId || !userId) return;
    const s = getRealtimeSocket(userId);

    const join = () => s.emit('mealplan:join', mealPlanId);
    const handleUpdate = () => {
      void queryClient.invalidateQueries({
        queryKey: mealPlanQueryKey(userId, mealPlanId),
      });
      void queryClient.invalidateQueries({
        queryKey: mealPlansQueryKey(userId),
      });
      void queryClient.invalidateQueries({ queryKey: ['grocery', userId] });
      void queryClient.invalidateQueries({ queryKey: ['nutrition', mealPlanId] });
    };
    const handleDelete = () => {
      queryClient.removeQueries({
        queryKey: mealPlanQueryKey(userId, mealPlanId),
      });
      void queryClient.invalidateQueries({
        queryKey: mealPlansQueryKey(userId),
      });
    };

    if (s.connected) join();
    s.on('connect', join);
    s.on('mealplan:updated', handleUpdate);
    s.on('mealplan:deleted', handleDelete);

    return () => {
      if (s.connected) s.emit('mealplan:leave', mealPlanId);
      s.off('connect', join);
      s.off('mealplan:updated', handleUpdate);
      s.off('mealplan:deleted', handleDelete);
    };
  }, [mealPlanId, userId, queryClient]);
}
