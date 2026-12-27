import { test as base, expect, type Page } from '@playwright/test';

/**
 * Mock API for the E2E suite, installed with Playwright route
 * interception. No live site, no backend, no credentials: `/auth/me`
 * answers 401 so the app runs in its guest mode (pantry, planner and
 * grocery data live in localStorage), and the recipe library is two
 * fixed fixture recipes. Anything unmocked under /api fails loudly
 * with a 404 JSON body instead of escaping to the network.
 */

const IMAGE =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400">' +
      '<rect width="640" height="400" fill="#a85638"/></svg>'
  );

export const PASTA = {
  id: 'e2e-tomato-pasta',
  slug: 'e2e-tomato-pasta',
  title: 'E2E Tomato Pasta',
  description: 'Fixture recipe for the browser E2E suite.',
  ingredients: [
    { name: 'pasta', quantity: 200, unit: 'g' },
    { name: 'tomato', quantity: 2, unit: 'pcs' },
    { name: 'garlic', quantity: 2, unit: 'cloves' },
  ],
  instructions: ['Boil the pasta.', 'Simmer tomato and garlic.', 'Combine and serve.'],
  prepTime: 5,
  cookTime: 15,
  servings: 2,
  cuisine: 'italian',
  tags: ['dinner'],
  difficulty: 'easy',
  imageUrl: IMAGE,
  source: 'seed',
};

export const SOUP = {
  id: 'e2e-lentil-soup',
  slug: 'e2e-lentil-soup',
  title: 'E2E Lentil Soup',
  description: 'Second fixture recipe, so search has something to filter out.',
  ingredients: [
    { name: 'lentils', quantity: 150, unit: 'g' },
    { name: 'onion', quantity: 1, unit: 'pcs' },
  ],
  instructions: ['Simmer everything until soft.'],
  prepTime: 10,
  cookTime: 30,
  servings: 4,
  cuisine: 'indian',
  tags: ['soup'],
  difficulty: 'easy',
  imageUrl: IMAGE,
  source: 'seed',
};

const RECIPES = [PASTA, SOUP];

async function mockApi(page: Page): Promise<void> {
  // First-visit overlays (guided tour, cookie banner) are not what this
  // suite tests; mark them seen so they cannot intercept clicks.
  await page.addInitScript(() => {
    localStorage.setItem('mealmate.tourSeen', '1');
    localStorage.setItem('mealmate.pageTours', 'legacy');
    localStorage.setItem(
      'mealmate_cookie_consent',
      JSON.stringify({
        essential: true,
        analytics: false,
        marketing: false,
        decidedAt: new Date().toISOString(),
      })
    );
  });

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/api/, '');
    const json = (status: number, body: unknown) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

    if (path === '/auth/me') return json(401, { message: 'Not signed in' });
    if (path === '/health') return json(200, { status: 'ok' });
    if (path === '/ai/capabilities') {
      return json(200, { success: true, available: false, features: {} });
    }
    if (path === '/recipes') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      const items = q
        ? RECIPES.filter((r) => r.title.toLowerCase().includes(q))
        : RECIPES;
      return json(200, {
        success: true,
        page: 1,
        limit: 100,
        total: items.length,
        pages: 1,
        items,
      });
    }
    const detail = path.match(/^\/recipes\/([^/]+)$/);
    if (detail) {
      const recipe = RECIPES.find((r) => r.id === detail[1]);
      return recipe
        ? json(200, { success: true, recipe })
        : json(404, { message: 'Recipe not found' });
    }
    if (path === '/ai/recipes/recommend') {
      return json(200, { success: true, count: 0, strategy: 'database', results: [] });
    }
    if (path === '/ai/recipes/search') {
      return json(200, {
        success: true,
        mode: 'keyword-fallback',
        query: '',
        count: RECIPES.length,
        items: RECIPES,
      });
    }
    // Unmocked endpoint: fail in the open. If a page starts needing a
    // new call, the test output names it instead of silently depending
    // on a real backend.
    return json(404, { message: `E2E mock: no fixture for ${route.request().method()} ${path}` });
  });
}

export const test = base.extend<{ mockApi: void }>({
  mockApi: [
    async ({ page }, use) => {
      await mockApi(page);
      await use();
    },
    { auto: true },
  ],
});

export { expect };
