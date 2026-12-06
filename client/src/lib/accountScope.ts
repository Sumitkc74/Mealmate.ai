import type { QueryClient } from '@tanstack/react-query';

/**
 * Account-identity scoping helpers.
 *
 * The auth cookie is shared by every tab, but each tab's in-memory auth
 * store is not. When another tab signs in as a different account, this
 * tab's UI still shows the previous account while every request it makes
 * rides on the new account's cookie. The persisted auth store in
 * localStorage is the one identity signal every tab shares synchronously,
 * so identity checks compare three things: the account an operation
 * started as, this tab's in-memory user, and the persisted user.
 */

export const AUTH_STORAGE_KEY = 'mealmate.auth';
export const GUEST_STORAGE_KEY = 'mealmate.guest';
export const GROCERY_CACHE_PREFIX = 'mealmate_grocery_cache_';

export interface PersistedAuthIdentity {
  /** True when a persisted auth entry exists at all. Absent entry =
   * unknown (storage cleared / never written): callers must not treat
   * that as a switch, or a cleared storage would block every request. */
  present: boolean;
  userId: string | null;
}

export function readPersistedAuthIdentity(): PersistedAuthIdentity {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (raw === null) return { present: false, userId: null };
    const parsed = JSON.parse(raw) as {
      state?: { user?: { id?: unknown } | null };
    };
    const id = parsed.state?.user?.id;
    return { present: true, userId: typeof id === 'string' && id ? id : null };
  } catch {
    return { present: false, userId: null };
  }
}

/**
 * True when the persisted identity proves another tab switched accounts
 * (signed in as someone else, or signed out) relative to this tab.
 */
export function persistedIdentityDiffers(tabUserId: string | null | undefined): boolean {
  const persisted = readPersistedAuthIdentity();
  if (!persisted.present) return false;
  return persisted.userId !== (tabUserId ?? null);
}

/**
 * True when `expectedUserId` is still the account this tab (in memory)
 * and the shared persisted store both believe is signed in. Long-running
 * work pinned to an account (offline flush, guest migration) checks this
 * before and after every request: a switch mid-flight aborts/retains
 * instead of writing the starting account's data as the new account.
 */
export function isAccountStillCurrent(
  expectedUserId: string,
  tabUserId: string | null | undefined
): boolean {
  if (tabUserId !== expectedUserId) return false;
  const persisted = readPersistedAuthIdentity();
  if (persisted.present && persisted.userId !== expectedUserId) return false;
  return true;
}

/** Remove every cached grocery list (all account scopes + legacy keys).
 * The offline queue is deliberately untouched: unsynced edits survive. */
export function clearGroceryCache(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(GROCERY_CACHE_PREFIX)) keys.push(key);
    }
    keys.forEach((key) => localStorage.removeItem(key));
  } catch (err) {
    console.warn('Could not clear grocery cache in localStorage', err);
  }
}

/**
 * Drop all React Query state belonging to the previous identity.
 * `keepMe` spares the ['me'] query itself (used when the identity change
 * was discovered by the /auth/me fetch that is still resolving).
 */
export function clearAccountQueryCache(
  qc: QueryClient,
  opts: { keepMe?: boolean } = {}
): void {
  if (opts.keepMe) {
    qc.removeQueries({
      predicate: (query) => query.queryKey[0] !== 'me',
    });
    qc.getMutationCache().clear();
  } else {
    qc.clear();
  }
}

// Account-scoped query keys: even if a cache clear is missed somewhere,
// one account's meal plans / grocery lists can never be read under
// another account's key. Prefix invalidations (['mealplans'], ['grocery'])
// still match these.
export const mealPlansQueryKey = (userId: string | null | undefined) =>
  ['mealplans', userId ?? 'guest'] as const;
export const mealPlanQueryKey = (
  userId: string | null | undefined,
  id: string | undefined
) => ['mealplan', userId ?? 'guest', id] as const;
export const groceryListsQueryKey = (userId: string | null | undefined) =>
  ['grocery', userId ?? 'guest'] as const;
export const groceryListQueryKey = (
  userId: string | null | undefined,
  id: string | undefined
) => ['grocery', userId ?? 'guest', id] as const;
