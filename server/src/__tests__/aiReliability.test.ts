/**
 * CRITICAL reliability group: AI wake/retry, semantic-search keyword
 * fallback relevance, and false ingredient matches.
 */
import axios from 'axios';
import { keywordRank } from '../utils/semanticFallback';
import { ingredientNamesMatch, stemWord } from '../utils/ingredientMatch';
import { findAllergyConflict } from '../utils/allergens';

// --- aiClient retry: mock axios.create, drive the real interceptors ---
type Handler = (arg: never) => unknown;
const requestHandlers: Handler[] = [];
const responseErrorHandlers: Handler[] = [];
const mockRequest = jest.fn();
const mockPost = jest.fn();
const mockGet = jest.fn();

jest.mock('axios', () => ({
  __esModule: true,
  default: {
    create: jest.fn(() => ({
      post: mockPost,
      get: mockGet,
      request: mockRequest,
      interceptors: {
        request: { use: (fn: Handler) => requestHandlers.push(fn) },
        response: {
          use: (_ok: Handler, err: Handler) => responseErrorHandlers.push(err),
        },
      },
    })),
    get: jest.fn(),
  },
}));

import {
  AI_RANKING_TIMEOUT_MS,
  AI_RANKING_TOTAL_BUDGET_MS,
  getRecommendations,
  getSimilarRecipes,
  isRetryableAiError,
  searchRecipesByMeaning,
  setAiRetrySleepForTests,
} from '../services/aiClient';

function aiError(
  status?: number,
  code?: string,
  url = '/recommend',
  timeout = 30_000,
  totalBudgetMs?: number
) {
  const config: Record<string, unknown> = {
    url,
    method: 'post',
    timeout,
    ...(totalBudgetMs !== undefined ? { __aiTotalBudgetMs: totalBudgetMs } : {}),
  };
  // Run the request interceptor so deadline/retry counters are set.
  for (const h of requestHandlers) h(config as never);
  return {
    ...(status !== undefined ? { response: { status } } : {}),
    ...(code ? { code } : {}),
    config,
  };
}

describe('aiClient wake/retry', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setAiRetrySleepForTests(async () => undefined);
  });
  afterAll(() => setAiRetrySleepForTests(null));

  it('retries a waking 503 and succeeds', async () => {
    // First attempt fails in the (mocked) transport; the response
    // interceptor retries through instance.request.
    mockPost.mockImplementation(async () => {
      const err = aiError(503);
      return responseErrorHandlers[0]!(err as never);
    });
    mockRequest.mockResolvedValue({ data: { success: true, count: 0, results: [] } });
    const res = await getRecommendations({ ingredients: ['rice'] });
    expect(res.success).toBe(true);
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it('gives up after two retries on persistent 503', async () => {
    const err = aiError(503);
    mockRequest.mockImplementation(async () => {
      throw err;
    });
    // Drive the interceptor repeatedly as axios would.
    let current: unknown = err;
    for (let i = 0; i < 5; i += 1) {
      try {
        await responseErrorHandlers[0]!(current as never);
        throw new Error('should not succeed');
      } catch (e) {
        current = e;
        if ((err.config.__aiRetryCount as number) >= 2) break;
      }
    }
    expect(err.config.__aiRetryCount).toBe(2);
    expect(mockRequest).toHaveBeenCalledTimes(2);
  });

  it('ranking calls (search/recommend/similar) use a 10s attempt within a 12s total budget', async () => {
    mockPost.mockResolvedValue({
      data: { success: true, count: 0, results: [], query: 'soup', recipe_id: 'r1' },
    });
    await searchRecipesByMeaning({ query: 'soup' });
    await getRecommendations({ ingredients: ['rice'] });
    await getSimilarRecipes('r1');

    expect(AI_RANKING_TIMEOUT_MS).toBe(10_000);
    expect(AI_RANKING_TOTAL_BUDGET_MS).toBe(12_000);
    expect(mockPost.mock.calls.map((c) => c[0])).toEqual(['/search', '/recommend', '/similar/r1']);
    for (const call of mockPost.mock.calls) {
      expect(call[2]).toEqual(
        expect.objectContaining({ timeout: 10_000, __aiTotalBudgetMs: 12_000 })
      );
    }
    // The request interceptor turns the budget into a ~12s deadline,
    // not the default attempt + 15s (which would allow ~21s of waits).
    const config: Record<string, unknown> = {
      ...(mockPost.mock.calls[0]![2] as object),
      url: '/search',
    };
    const before = Date.now();
    for (const h of requestHandlers) h(config as never);
    const deadline = config.__aiDeadline as number;
    expect(deadline - before).toBeGreaterThan(11_000);
    expect(deadline - before).toBeLessThanOrEqual(12_000);
  });

  it('a ranking call that times out at 10s does not retry into a second wait', async () => {
    // ECONNABORTED at exactly 10s is retryable in isolation...
    expect(isRetryableAiError({ code: 'ECONNABORTED' }, { timeout: 10_000 })).toBe(true);
    const err = aiError(undefined, 'ECONNABORTED', '/search', 10_000, 12_000);
    // ...but 10s of the 12s budget is already spent, so after the 0.8s
    // backoff only ~1.2s would remain: fall back instead of retrying.
    err.config.__aiDeadline = Date.now() + 2_000;
    await expect(responseErrorHandlers[0]!(err as never)).rejects.toBe(err);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('a fast waking 503 on a ranking call still retries, clamped to the budget', async () => {
    const err = aiError(503, undefined, '/search', 10_000, 12_000);
    // 7s of the budget already spent when the 503 arrives.
    err.config.__aiDeadline = Date.now() + 5_000;
    mockRequest.mockResolvedValue({ data: { success: true, count: 0, results: [] } });
    const res = (await responseErrorHandlers[0]!(err as never)) as { data: { success: boolean } };
    expect(res.data.success).toBe(true);
    expect(mockRequest).toHaveBeenCalledTimes(1);
    // Retry timeout is the remaining budget after backoff (~4.2s),
    // never a fresh 10s, so attempts + backoff stay within ~12s.
    const retryTimeout = (mockRequest.mock.calls[0]![0] as { timeout: number }).timeout;
    expect(retryTimeout).toBeGreaterThan(4_000);
    expect(retryTimeout).toBeLessThanOrEqual(4_200);
  });

  it('never retries 4xx, 429, or a long timeout; retries fast network errors', () => {
    expect(isRetryableAiError({ response: { status: 404 } }, { url: '/similar/x' })).toBe(false);
    expect(isRetryableAiError({ response: { status: 429 } }, { url: '/chat' })).toBe(false);
    expect(isRetryableAiError({ response: { status: 401 } }, { url: '/chat' })).toBe(false);
    expect(isRetryableAiError({ code: 'ECONNABORTED' }, { timeout: 30_000 })).toBe(false);
    expect(isRetryableAiError({ code: 'ECONNABORTED' }, { timeout: 4_000 })).toBe(true);
    expect(isRetryableAiError({ code: 'ECONNREFUSED' }, {})).toBe(true);
    expect(isRetryableAiError({ response: { status: 503 } }, { url: '/chat' })).toBe(true);
    // 502 on a mutating call is ambiguous (may have been processed).
    expect(
      isRetryableAiError({ response: { status: 502 } }, { url: '/interactions/record', method: 'post' })
    ).toBe(false);
    expect(
      isRetryableAiError({ response: { status: 502 } }, { url: '/search', method: 'post' })
    ).toBe(true);
  });
});

describe('semantic keyword fallback', () => {
  const recipes = [
    { title: 'Tomato Basil Pasta', tags: ['italian'], ingredients: [{ name: 'pasta' }, { name: 'tomato' }] },
    { title: 'Chicken Noodle Soup', tags: ['soup', 'comfort'], ingredients: [{ name: 'noodles' }, { name: 'chicken' }] },
    { title: 'Greek Salad', tags: ['light', 'low-carb'], ingredients: [{ name: 'cucumber' }, { name: 'feta' }] },
    { title: 'Beef Burger', tags: ['american'], ingredients: [{ name: 'beef' }, { name: 'bun' }] },
    { title: 'Roasted Eggplant', tags: ['vegan'], ingredients: [{ name: 'eggplant' }] },
    { title: 'Hearty Lentil Stew', tags: ['hearty', 'comfort'], ingredients: [{ name: 'lentils' }] },
  ];

  it('stems plurals: "pastas" ranks pasta first, noodle dish second', () => {
    const titles = keywordRank(recipes, 'pastas', 5).map((r) => r.recipe.title);
    expect(titles[0]).toBe('Tomato Basil Pasta');
    expect(titles[1]).toBe('Chicken Noodle Soup');
    expect(titles).not.toContain('Beef Burger');
  });

  it('"healthy" surfaces light/salad recipes above a burger', () => {
    const titles = keywordRank(recipes, 'healthy', 5).map((r) => r.recipe.title);
    expect(titles[0]).toBe('Greek Salad');
    expect(titles).not.toContain('Beef Burger');
  });

  it('"warm comforting" surfaces soup/stew first', () => {
    const titles = keywordRank(recipes, 'warm comforting', 5).map((r) => r.recipe.title);
    expect(['Chicken Noodle Soup', 'Hearty Lentil Stew']).toContain(titles[0]);
    expect(titles).not.toContain('Greek Salad');
    expect(titles).not.toContain('Beef Burger');
  });

  it('a named ingredient is mandatory in the fallback too', () => {
    const timed = [
      { title: 'Lemon Garlic Salmon', tags: ['dinner'], prepTime: 5, cookTime: 12, ingredients: [{ name: 'salmon' }] },
      { title: 'Teriyaki Tofu Bowl', tags: ['dinner'], prepTime: 5, cookTime: 15, ingredients: [{ name: 'tofu' }] },
      { title: 'Beef Tacos', tags: ['dinner'], prepTime: 10, cookTime: 10, ingredients: [{ name: 'ground beef' }] },
      { title: 'Greek Chicken Souvlaki', tags: ['dinner'], prepTime: 15, cookTime: 25, ingredients: [{ name: 'chicken breast' }] },
      { title: 'Quick Chicken Stir Fry', tags: ['dinner'], prepTime: 5, cookTime: 10, ingredients: [{ name: 'chicken breast' }] },
    ];
    // Only the chicken recipe inside the time limit; quick
    // salmon/tofu/beef dinners are not matches for "chicken".
    expect(
      keywordRank(timed, 'Chicken dinner in under 20 minutes', 5).map((r) => r.recipe.title)
    ).toEqual(['Quick Chicken Stir Fry']);
  });

  it('"egg" does not match eggplant; unrelated queries return nothing', () => {
    expect(keywordRank(recipes, 'egg', 5)).toEqual([]);
    expect(keywordRank(recipes, 'quantum rocket', 5)).toEqual([]);
  });
});

describe('false ingredient matches', () => {
  it.each([
    ['egg', 'eggplant', false],
    ['rice', 'licorice', false],
    ['pea', 'peanut', false],
    ['peas', 'peanuts', false],
    ['butter', 'peanut butter', false],
    ['milk', 'coconut milk', false],
    ['flour', 'almond flour', false],
    ['olive oil', 'sesame oil', false],
    ['rice', 'rice vinegar', false],
    ['chicken', 'chicken broth', false],
    ['chicken', 'chicken breast', true],
    ['olive oil', 'extra virgin olive oil', true],
    ['tomatoes', 'tomato', true],
    ['scallions', 'green onions', true],
    ['egg', 'eggs', true],
  ])('%s vs %s -> %s', (a, b, expected) => {
    expect(ingredientNamesMatch(a, b)).toBe(expected);
  });

  it('allergen matching: no eggplant/peanut-butter false positives', () => {
    expect(findAllergyConflict(['eggplant', 'rice'], ['eggs'])).toBeNull();
    expect(findAllergyConflict(['peanut butter'], ['dairy'])).toBeNull();
    expect(findAllergyConflict(['almond flour'], ['gluten'])).toBeNull();
    expect(findAllergyConflict(['licorice'], ['rice'])).toBeNull();
    expect(findAllergyConflict(['peanut'], ['pea'])).toBeNull();
    // Real matches still fire, including compounds.
    expect(findAllergyConflict(['egg white'], ['eggs'])).not.toBeNull();
    expect(findAllergyConflict(['buttermilk'], ['dairy'])).not.toBeNull();
    expect(findAllergyConflict(['peanut butter'], ['peanuts'])).not.toBeNull();
    expect(findAllergyConflict(['all-purpose flour'], ['gluten'])).not.toBeNull();
  });

  it('stemming never truncates into a different food', () => {
    expect(stemWord('eggplant')).toBe('eggplant');
    expect(stemWord('peanut')).toBe('peanut');
    expect(stemWord('pastas')).toBe('pasta');
    expect(stemWord('comforting')).toBe('comfort');
    expect(stemWord('berries')).toBe('berry');
    expect(stemWord('berry')).toBe('berry');
  });
});

// Silence unused-import lint for the axios mock factory reference.
void axios;
