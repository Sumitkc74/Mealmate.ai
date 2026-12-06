import { useEffect } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import {
  AUTH_STORAGE_KEY,
  GUEST_STORAGE_KEY,
  clearAccountQueryCache,
  clearGroceryCache,
} from '@/lib/accountScope';
import { disconnectRealtimeSocket } from '@/lib/realtime';

export interface CrossTabSyncDeps {
  queryClient: QueryClient;
  /** Full reload after an account switch: component-local state (forms
   * holding the previous account's pantry/profile) cannot be trusted to
   * submit under the new cookie, and only a reload drops all of it. */
  reload: () => void;
}

/**
 * Handle one `storage` event from another tab. Exported for tests; the
 * hook below wires it to the real window/reload.
 *
 * - Auth key: rehydrate the persisted auth store. If the user id changed
 *   (sign-in as someone else, or sign-out), drop the query + grocery
 *   caches, disconnect the realtime socket (it holds the old account's
 *   rooms), and reload so no stale-tab state can PATCH the previous
 *   account's data onto the new cookie account.
 * - Guest key: rehydrate the guest store so guest edits in another tab
 *   appear here instead of being overwritten by this tab's stale copy
 *   on its next write.
 * - key === null (localStorage.clear() in another tab): both.
 */
export async function handleCrossTabStorageEvent(
  event: Pick<StorageEvent, 'key' | 'newValue'>,
  deps: CrossTabSyncDeps
): Promise<void> {
  const { key, newValue } = event;
  if (key !== null && key !== AUTH_STORAGE_KEY && key !== GUEST_STORAGE_KEY) {
    return;
  }

  if (key === null || key === GUEST_STORAGE_KEY) {
    if (newValue === null && key === GUEST_STORAGE_KEY) {
      useGuestStore.getState().clearAll();
    } else if (key === null && newValue === null) {
      useGuestStore.getState().clearAll();
    } else {
      await useGuestStore.persist.rehydrate();
    }
  }

  if (key === null || key === AUTH_STORAGE_KEY) {
    const prevUserId = useAuthStore.getState().user?.id ?? null;
    if (newValue === null) {
      // Persisted auth was removed (sign-out / storage clear elsewhere).
      // rehydrate() with no stored value keeps current state, so clear
      // explicitly.
      useAuthStore.getState().logout();
    } else {
      await useAuthStore.persist.rehydrate();
    }
    const nextUserId = useAuthStore.getState().user?.id ?? null;
    if (nextUserId !== prevUserId) {
      clearAccountQueryCache(deps.queryClient);
      clearGroceryCache();
      disconnectRealtimeSocket();
      deps.reload();
    }
  }
}

/**
 * App-level identity hygiene:
 * 1. Cross-tab storage sync (above).
 * 2. Any in-tab identity change (login, register, 401-logout, account
 *    delete, session restore as a different user) clears the React
 *    Query cache, the grocery cache, and the realtime socket — not
 *    only the explicit logout path. Same-account profile updates do
 *    not clear anything.
 */
export function useCrossTabSync(): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      void handleCrossTabStorageEvent(event, {
        queryClient,
        reload: () => window.location.reload(),
      });
    };
    window.addEventListener('storage', onStorage);

    const unsubscribe = useAuthStore.subscribe((state, prev) => {
      const nextId = state.user?.id ?? null;
      const prevId = prev.user?.id ?? null;
      if (nextId !== prevId) {
        clearAccountQueryCache(queryClient);
        clearGroceryCache();
        disconnectRealtimeSocket();
      }
    });

    return () => {
      window.removeEventListener('storage', onStorage);
      unsubscribe();
    };
  }, [queryClient]);
}
