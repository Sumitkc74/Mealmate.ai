/**
 * Guest favorite recipes, kept in this browser only (guests try
 * non-AI features locally). On sign-in the list merges into the
 * account through guest migration and the local copy clears.
 */
export const GUEST_FAVORITES_KEY = 'mealmate.guestFavorites';

const CHANGE_EVENT = 'mealmate:guest-favorites-changed';

export function getGuestFavorites(): string[] {
  try {
    const raw = localStorage.getItem(GUEST_FAVORITES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((id): id is string => typeof id === 'string' && id !== ''))];
  } catch {
    return [];
  }
}

export function setGuestFavorites(ids: string[]): void {
  try {
    const unique = [...new Set(ids.filter((id) => id !== ''))];
    if (unique.length === 0) localStorage.removeItem(GUEST_FAVORITES_KEY);
    else localStorage.setItem(GUEST_FAVORITES_KEY, JSON.stringify(unique));
  } catch {
    // Storage unavailable (private mode): favorites just don't persist.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function toggleGuestFavorite(recipeId: string): string[] {
  const current = getGuestFavorites();
  const next = current.includes(recipeId)
    ? current.filter((id) => id !== recipeId)
    : [...current, recipeId];
  setGuestFavorites(next);
  return next;
}

/** Subscribe to guest-favorite changes in this tab and other tabs. */
export function subscribeGuestFavorites(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}
