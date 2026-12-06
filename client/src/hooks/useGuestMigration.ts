import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore, hasGuestData } from '@/stores/guestStore';
import { migrateGuestData } from '@/lib/guestMigration';
import { getGuestFavorites } from '@/lib/favorites';

/**
 * Single trigger for guest-data migration. Runs once when a user is present
 * and the guest store holds data — covering login, register, and session
 * restore via useMe, all through the same path. The ref guard resets on
 * logout, and the migration itself is guarded against concurrent runs, so
 * it can never post the same items twice.
 */
export function useGuestMigrationOnSignIn() {
  const user = useAuthStore((s) => s.user);
  const guestHasData = useGuestStore((s) =>
    hasGuestData({
      pantry: s.pantry,
      mealPlans: s.mealPlans,
      groceryLists: s.groceryLists,
      recipes: s.recipes,
      allergies: s.allergies,
      dietaryPreferences: s.dietaryPreferences,
      cookingHistory: s.cookingHistory,
    })
  );
  const qc = useQueryClient();
  const ranForUserRef = useRef<string | null>(null);

  useEffect(() => {
    if (!user) {
      ranForUserRef.current = null;
      return;
    }
    // Keyed by account: a switch A -> B re-arms migration for B instead
    // of being suppressed by A's run.
    if (
      (!guestHasData && getGuestFavorites().length === 0) ||
      ranForUserRef.current === user.id
    )
      return;
    ranForUserRef.current = user.id;
    void migrateGuestData(qc)
      .then(() => {
        // If anything is still waiting (items failed, or the session check
        // aborted the run), arm the hook to retry on the next sign-in
        // instead of swallowing the failure.
        if (
          hasGuestData({
            pantry: useGuestStore.getState().pantry,
            mealPlans: useGuestStore.getState().mealPlans,
            groceryLists: useGuestStore.getState().groceryLists,
            recipes: useGuestStore.getState().recipes,
            allergies: useGuestStore.getState().allergies,
            dietaryPreferences: useGuestStore.getState().dietaryPreferences,
            cookingHistory: useGuestStore.getState().cookingHistory,
          })
        ) {
          ranForUserRef.current = null;
        }
      })
      .catch((err) => {
        // Migration is best-effort; a failure must never break sign-in.
        console.warn('[guest migration] failed:', err);
        ranForUserRef.current = null;
      });
  }, [user, guestHasData, qc]);
}
