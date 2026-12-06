import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import {
  getGuestFavorites,
  subscribeGuestFavorites,
  toggleGuestFavorite,
} from '@/lib/favorites';
import { useAuthStore } from '@/stores/authStore';

/**
 * Favorite (saved) recipes. Signed in: the account's list, toggled
 * through the API and mirrored into the auth store. Guest: a
 * browser-local list that merges into the account on sign-in.
 * Ids may dangle (recipe since deleted) — callers filter by the
 * recipes they actually have.
 */
export function useFavorites() {
  const user = useAuthStore((s) => s.user);
  const [guestIds, setGuestIds] = useState<string[]>(() => getGuestFavorites());

  useEffect(
    () => subscribeGuestFavorites(() => setGuestIds(getGuestFavorites())),
    []
  );

  const favoriteIds = useMemo(
    () => (user ? user.favoriteRecipes ?? [] : guestIds),
    [user, guestIds]
  );

  const toggleFavorite = useCallback(
    async (recipeId: string) => {
      const state = useAuthStore.getState();
      const currentUser = state.user;
      if (!currentUser) {
        setGuestIds(toggleGuestFavorite(recipeId));
        return;
      }
      const isFavorite = (currentUser.favoriteRecipes ?? []).includes(recipeId);
      const { data } = isFavorite
        ? await api.delete<{ favoriteRecipes: string[] }>(
            `/recipes/${recipeId}/favorite`
          )
        : await api.post<{ favoriteRecipes: string[] }>(
            `/recipes/${recipeId}/favorite`
          );
      const latest = useAuthStore.getState().user;
      if (latest && latest.id === currentUser.id) {
        useAuthStore
          .getState()
          .setUser({ ...latest, favoriteRecipes: data.favoriteRecipes });
      }
    },
    []
  );

  const isFavorite = useCallback(
    (recipeId: string) => favoriteIds.includes(recipeId),
    [favoriteIds]
  );

  return { favoriteIds, isFavorite, toggleFavorite };
}
