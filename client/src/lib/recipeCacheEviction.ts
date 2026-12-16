/**
 * Evict recipe API responses from the service-worker CacheStorage.
 *
 * Workbox NetworkFirst caches successful /api/recipes responses for
 * offline use, but a successful DELETE or a definitive 404 does not
 * remove the previous 200 detail/list entries — a later offline visit
 * could resurrect a deleted recipe. React Query invalidation alone
 * cannot reach CacheStorage, so delete/404 paths call this.
 */
export const RECIPE_API_CACHE = 'mealmate-api';

export async function evictRecipeFromOfflineCache(
  recipeIdOrSlug: string,
  cacheStorage: CacheStorage | undefined =
    typeof caches !== 'undefined' ? caches : undefined
): Promise<number> {
  if (!cacheStorage || !recipeIdOrSlug) return 0;
  try {
    const cache = await cacheStorage.open(RECIPE_API_CACHE);
    const requests = await cache.keys();
    let deleted = 0;
    for (const request of requests) {
      let pathname: string;
      try {
        pathname = new URL(request.url).pathname;
      } catch {
        continue;
      }
      const isDetail = pathname === `/api/recipes/${recipeIdOrSlug}`;
      const isList = pathname === '/api/recipes';
      if (isDetail || isList) {
        if (await cache.delete(request)) deleted += 1;
      }
    }
    return deleted;
  } catch {
    // CacheStorage unavailable (private mode, old browser): online
    // behaviour is unaffected; offline fallback simply stays as-is.
    return 0;
  }
}
