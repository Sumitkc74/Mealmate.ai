/**
 * Evict recipe API responses from the service-worker CacheStorage.
 *
 * Workbox NetworkFirst caches successful /api/recipes responses for
 * offline use, but a successful DELETE or a definitive 404 does not
 * remove the previous 200 detail/list entries — a later offline visit
 * could resurrect a deleted recipe. React Query invalidation alone
 * cannot reach CacheStorage, so delete/404 paths call this.
 *
 * The API accepts a recipe id OR its slug, so both aliases must go:
 * callers pass every alias they know, and cached detail bodies are
 * also inspected so an alias the caller did not know (e.g. only the
 * slug was requested and 404'd) is still evicted when its cached
 * body carries the matching id/slug.
 */
export const RECIPE_API_CACHE = 'mealmate-api';

async function cachedBodyMatches(
  cache: Cache,
  request: Request,
  aliases: Set<string>
): Promise<boolean> {
  try {
    const response = await cache.match(request);
    if (!response) return false;
    const data = (await response.clone().json()) as {
      recipe?: { id?: unknown; _id?: unknown; slug?: unknown };
    };
    const recipe = data?.recipe;
    if (!recipe) return false;
    return [recipe.id, recipe._id, recipe.slug].some(
      (value) => typeof value === 'string' && aliases.has(value)
    );
  } catch {
    return false;
  }
}

export async function evictRecipeFromOfflineCache(
  recipeIdOrSlug: string | string[],
  cacheStorage: CacheStorage | undefined =
    typeof caches !== 'undefined' ? caches : undefined
): Promise<number> {
  const aliases = new Set(
    (Array.isArray(recipeIdOrSlug) ? recipeIdOrSlug : [recipeIdOrSlug]).filter(
      Boolean
    )
  );
  if (!cacheStorage || aliases.size === 0) return 0;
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
      const isList = pathname === '/api/recipes';
      const detailAlias = pathname.startsWith('/api/recipes/')
        ? decodeURIComponent(pathname.slice('/api/recipes/'.length))
        : null;
      const isDetail =
        detailAlias !== null && detailAlias !== '' && !detailAlias.includes('/');
      if (
        isList ||
        (isDetail && aliases.has(detailAlias)) ||
        (isDetail && (await cachedBodyMatches(cache, request, aliases)))
      ) {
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
