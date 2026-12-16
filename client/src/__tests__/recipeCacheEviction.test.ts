import { describe, expect, it, vi } from 'vitest';
import { evictRecipeFromOfflineCache } from '../lib/recipeCacheEviction';

function fakeCacheStorage(urls: string[]) {
  const store = new Map(urls.map((u) => [u, new Response('{}')]));
  const cache = {
    keys: vi.fn(async () => [...store.keys()].map((u) => new Request(u))),
    delete: vi.fn(async (req: Request) => store.delete(req.url)),
    match: vi.fn(async (req: Request) => store.get(req.url)),
  };
  return { storage: { open: vi.fn(async () => cache) } as unknown as CacheStorage, store };
}

describe('evictRecipeFromOfflineCache', () => {
  it('cached detail + list -> evict -> offline lookup finds nothing', async () => {
    const { storage, store } = fakeCacheStorage([
      'https://mealmate.example/api/recipes/abc123',
      'https://mealmate.example/api/recipes?page=1&limit=12',
      'https://mealmate.example/api/recipes/other456',
      'https://mealmate.example/api/ai/capabilities',
    ]);
    const deleted = await evictRecipeFromOfflineCache('abc123', storage);
    expect(deleted).toBe(2);
    // Simulated offline/timeout fallback reads:
    expect(store.has('https://mealmate.example/api/recipes/abc123')).toBe(false);
    expect(store.has('https://mealmate.example/api/recipes?page=1&limit=12')).toBe(false);
    expect(store.has('https://mealmate.example/api/recipes/other456')).toBe(true);
    expect(store.has('https://mealmate.example/api/ai/capabilities')).toBe(true);
  });

  it('is a no-op without CacheStorage', async () => {
    await expect(evictRecipeFromOfflineCache('abc123', undefined)).resolves.toBe(0);
  });
});
