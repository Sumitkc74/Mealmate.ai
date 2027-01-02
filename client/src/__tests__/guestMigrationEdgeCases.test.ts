import { describe, it, expect, beforeEach, vi } from 'vitest';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore, newGuestId } from '@/stores/guestStore';
import {
  migrateGuestData,
  mergeGuestPantry,
  normalizeGuestImageUrl,
} from '@/lib/guestMigration';
import { getGuestFavorites, setGuestFavorites } from '@/lib/favorites';
import type { PantryItem, User } from '@/types';
import type { RecipeInput } from '@/hooks/useRecipes';

/**
 * Edge cases for guest-to-account migration beyond the main flow
 * in guestMigration.test.ts: concurrent triggers, account/session
 * mismatch and mid-flight account switch, household size, the
 * 500-item pantry cap, orphan grocery lists, favorite 404/500,
 * dangling plan slots, cooking-history dedupe, and the pure
 * helpers (image URL normalization, pantry merge arithmetic).
 */
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const mockedGet = api.get as unknown as ReturnType<typeof vi.fn>;
const mockedPost = api.post as unknown as ReturnType<typeof vi.fn>;
const mockedPatch = api.patch as unknown as ReturnType<typeof vi.fn>;

const soupInput: RecipeInput = {
  title: 'Guest Soup',
  description: 'A guest soup',
  cuisine: 'italian',
  tags: ['quick'],
  difficulty: 'easy',
  prepTime: 5,
  cookTime: 20,
  servings: 2,
  imageUrl: 'https://example.com/soup.jpg',
  ingredients: [{ name: 'Tomato', quantity: 3, unit: 'pcs' }],
  instructions: ['Blend.', 'Simmer.'],
  nutrition: { calories: 120 },
};

const testUser: User = {
  id: 'u1',
  name: 'Migrate Test',
  email: 'migrate@example.com',
  role: 'user',
  pantry: [],
  dietaryPreferences: [],
  allergies: [],
};

function patchEchoesUser() {
  mockedPatch.mockImplementation(async (_url: string, body: Record<string, unknown>) => ({
    data: { user: { ...testUser, ...body } },
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useGuestStore.getState().clearAll();
  setGuestFavorites([]);
  useAuthStore.setState({ user: testUser });
  mockedGet.mockResolvedValue({ data: { user: testUser } });
  patchEchoesUser();
});

describe('normalizeGuestImageUrl', () => {
  it.each([
    ['https://example.com/a.jpg', 'https://example.com/a.jpg'],
    ['http://example.com/a.jpg', 'https://example.com/a.jpg'],
    ['  https://example.com/a.jpg  ', 'https://example.com/a.jpg'],
    [undefined, null],
    ['', null],
    ['   ', null],
    ['/relative/a.jpg', null],
    ['data:image/png;base64,AAAA', null],
    ['javascript:alert(1)', null],
    ['ftp://example.com/a.jpg', null],
    ['not a url', null],
  ])('%s -> %s', (input, expected) => {
    expect(normalizeGuestImageUrl(input as string | undefined)).toBe(expected);
  });
});

describe('mergeGuestPantry', () => {
  const item = (partial: Partial<PantryItem>): PantryItem =>
    ({ ingredient: 'Rice', category: 'pantry', ...partial }) as PantryItem;

  it('sums compatible units after normalization (kg + g -> g)', () => {
    const merged = mergeGuestPantry(
      [item({ quantity: '1', unit: 'kg' })],
      [item({ quantity: '500', unit: 'g' })]
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ quantity: '1500', unit: 'g' });
  });

  it('keeps incompatible units as separate entries, losing nothing', () => {
    const merged = mergeGuestPantry(
      [item({ ingredient: 'Egg', quantity: '6', unit: 'pcs' })],
      [item({ ingredient: 'egg', quantity: '300', unit: 'g' })]
    );
    expect(merged).toHaveLength(2);
  });

  it('keeps non-numeric, zero and negative quantities as their own entries', () => {
    const merged = mergeGuestPantry(
      [item({ quantity: '2', unit: 'kg' })],
      [
        item({ quantity: 'a bag', unit: 'kg' }),
        item({ quantity: '0', unit: 'kg' }),
        item({ quantity: '-1', unit: 'kg' }),
      ]
    );
    expect(merged).toHaveLength(4);
    expect(merged[0]).toMatchObject({ quantity: '2', unit: 'kg' });
  });

  it('accumulates repeated guest items and keeps the later expiry', () => {
    const merged = mergeGuestPantry(
      [item({ quantity: '100', unit: 'g', expiresAt: '2027-01-10' })],
      [
        item({ quantity: '100', unit: 'g', expiresAt: '2027-02-01' }),
        item({ quantity: '50', unit: 'g', expiresAt: '2027-01-20' }),
      ]
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ quantity: '250', expiresAt: '2027-02-01' });
  });
});

describe('migrateGuestData edge cases', () => {
  it('concurrent triggers share one run and post each recipe once', async () => {
    const s = useGuestStore.getState();
    s.addRecipe(soupInput);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mockedPost.mockImplementation(async (url: string) => {
      if (url === '/recipes') {
        await gate;
        return { data: { recipe: { id: 'server-recipe-1' } } };
      }
      throw new Error(`unexpected POST ${url}`);
    });

    const first = migrateGuestData();
    const second = migrateGuestData();
    expect(second).toBe(first);
    release();
    const result = await first;
    expect(result.recipesMigrated).toBe(1);
    expect(mockedPost.mock.calls.filter((c) => c[0] === '/recipes')).toHaveLength(1);
  });

  it('keeps everything when the session belongs to a different account', async () => {
    const s = useGuestStore.getState();
    s.addRecipe(soupInput);
    mockedGet.mockResolvedValue({ data: { user: { ...testUser, id: 'someone-else' } } });

    const result = await migrateGuestData();
    expect(result.recipesMigrated).toBe(0);
    expect(result.failures.join(' ')).toContain('different account');
    expect(mockedPost).not.toHaveBeenCalled();
    expect(mockedPatch).not.toHaveBeenCalled();
    expect(useGuestStore.getState().recipes).toHaveLength(1);
  });

  it('aborts without clearing guest data if the account switches mid-flight', async () => {
    const s = useGuestStore.getState();
    const recipe = s.addRecipe(soupInput);
    mockedPost.mockImplementation(async (url: string) => {
      if (url === '/recipes') {
        // Another tab signs in as a different account while the
        // upload is in flight.
        useAuthStore.setState({ user: { ...testUser, id: 'u2' } });
        return { data: { recipe: { id: 'server-recipe-1' } } };
      }
      throw new Error(`unexpected POST ${url}`);
    });

    const result = await migrateGuestData();
    expect(result.recipesMigrated).toBe(0);
    // The guest recipe stays for a later sign-in as the right
    // account; its server id is not recorded against either account.
    expect(useGuestStore.getState().recipes.map((r) => r.id)).toEqual([recipe.id]);
    expect(Object.values(useGuestStore.getState().migratedRecipeIds)).toEqual([]);
  });

  it('migrates household size only when the account has none set', async () => {
    useGuestStore.getState().setHouseholdSize(4);
    await migrateGuestData();
    expect(mockedPatch).toHaveBeenCalledWith(
      '/auth/me',
      expect.objectContaining({ householdSize: 4 })
    );
    expect(useGuestStore.getState().householdSize).toBeUndefined();
  });

  it('never overwrites an account household size with the guest one', async () => {
    const accountUser = { ...testUser, householdSize: 2 };
    useAuthStore.setState({ user: accountUser });
    mockedGet.mockResolvedValue({ data: { user: accountUser } });
    useGuestStore.getState().setHouseholdSize(4);

    await migrateGuestData();
    expect(mockedPatch).not.toHaveBeenCalled();
  });

  it('keeps the guest household size for retry when its PATCH fails', async () => {
    useGuestStore.getState().setHouseholdSize(4);
    mockedPatch.mockRejectedValue(new Error('offline'));

    const result = await migrateGuestData();
    expect(result.failures.join(' ')).toContain('household size');
    expect(useGuestStore.getState().householdSize).toBe(4);
  });

  it('fails the pantry merge (and keeps guest items) past the 500-item cap', async () => {
    useGuestStore.setState({
      pantry: Array.from({ length: 501 }, (_, i) => ({
        ingredient: `item-${i}`,
        quantity: '1',
        unit: 'pcs',
        category: 'pantry',
      })) as PantryItem[],
    });

    const result = await migrateGuestData();
    expect(result.pantryMerged).toBe(0);
    expect(result.failures.join(' ')).toContain('500-item');
    expect(mockedPatch).not.toHaveBeenCalled();
    expect(useGuestStore.getState().pantry).toHaveLength(501);
  });

  it('keeps a grocery list that has no meal plan to regenerate from', async () => {
    const now = new Date().toISOString();
    useGuestStore.getState().addGroceryList({
      id: newGuestId(),
      user: 'guest',
      mealPlan: '',
      items: [],
      createdAt: now,
      updatedAt: now,
    });

    const result = await migrateGuestData();
    expect(result.listsRegenerated).toBe(0);
    expect(result.listsFailed).toBe(1);
    expect(useGuestStore.getState().groceryLists).toHaveLength(1);
  });

  it('drops a favorite the server says is gone (404) but keeps one that errors', async () => {
    setGuestFavorites(['gone-recipe', 'flaky-recipe']);
    mockedPost.mockImplementation(async (url: string) => {
      if (url === '/recipes/gone-recipe/favorite') {
        throw Object.assign(new Error('not found'), { response: { status: 404 } });
      }
      if (url === '/recipes/flaky-recipe/favorite') {
        throw Object.assign(new Error('server error'), { response: { status: 500 } });
      }
      throw new Error(`unexpected POST ${url}`);
    });

    const result = await migrateGuestData();
    expect(getGuestFavorites()).toEqual(['flaky-recipe']);
    expect(result.failures.join(' ')).toContain('favorite flaky-recipe');
  });

  it('removes a dangling guest slot id with a warning and migrates the plan', async () => {
    const s = useGuestStore.getState();
    const recipe = s.addRecipe(soupInput);
    const plan = s.createMealPlan('2026-11-23');
    s.assignSlot(plan.id, 'Monday', 'lunch', recipe);
    // A slot pointing at a guest recipe that no longer exists.
    useGuestStore.setState((state) => ({
      mealPlans: state.mealPlans.map((p) =>
        p.id === plan.id
          ? {
              ...p,
              days: p.days.map((d) =>
                d.day === 'Monday' ? { ...d, dinner: [newGuestId()] } : d
              ),
            }
          : p
      ),
    }));
    mockedPost.mockImplementation(async (url: string) => {
      if (url === '/recipes') return { data: { recipe: { id: 'server-recipe-1' } } };
      if (url === '/mealplans') return { data: { plan: { id: 'server-plan-1' } } };
      throw new Error(`unexpected POST ${url}`);
    });

    const result = await migrateGuestData();
    expect(result.plansMigrated).toBe(1);
    expect(result.warnings.join(' ')).toContain('no longer exists');
    const planCall = mockedPost.mock.calls.find((c) => c[0] === '/mealplans');
    const monday = (planCall?.[1] as { days: Array<Record<string, unknown>> }).days.find(
      (d) => d.day === 'Monday'
    );
    expect(monday?.lunch).toEqual(['server-recipe-1']);
    expect(monday?.dinner).toEqual([]);
    expect(useGuestStore.getState().mealPlans).toEqual([]);
  });

  it('dedupes cooking history already on the account', async () => {
    const entry = {
      recipeId: 'server-recipe-9',
      recipeTitle: 'Already There',
      cookedAt: '2026-11-20T00:00:00.000Z',
      rating: 4,
    };
    const accountUser = { ...testUser, cookingHistory: [entry] };
    useAuthStore.setState({ user: accountUser });
    mockedGet.mockResolvedValue({ data: { user: accountUser } });
    useGuestStore.getState().addCookingHistoryEntry({ ...entry });

    await migrateGuestData();
    const historyPatch = mockedPatch.mock.calls.find(
      (c) => (c[1] as Record<string, unknown>).cookingHistory
    );
    expect(
      (historyPatch?.[1] as { cookingHistory: unknown[] }).cookingHistory
    ).toHaveLength(1);
    expect(useGuestStore.getState().cookingHistory).toEqual([]);
  });
});
