import { Types } from 'mongoose';
import { connectReplicaSetDB, clearDB, disconnectReplicaSetDB } from '../test/db';
import { User } from '../models/User';
import { Recipe } from '../models/Recipe';
import { MealPlan } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { DeletionRequest } from '../models/DeletionRequest';
import { RecipeSuggestion } from '../models/RecipeSuggestion';
import { listAdminUsers } from '../services/adminUsers';
import { listDeletionRequests } from '../services/deletionRequestAdmin';
import { listRecipeSuggestions } from '../services/recipeSuggestionAdmin';
import { listReviewQueue } from '../services/reviewQueue';
import { getReverifyStatus } from '../services/reverifyStatus';
import { deleteUserAccount } from '../services/accountDeletion';
import { currentWeekStart, normalizeWeekStartDate, parseWeekStartDate } from '../utils/week';
import { parsePagination } from '../utils/pagination';

jest.mock('../services/ragSync', () => ({
  syncRecipesToRag: jest.fn(async () => ({ outcome: 'ok', synced: 0, skipped: 0, failed: 0 })),
}));

beforeAll(async () => {
  await connectReplicaSetDB();
});
afterEach(async () => {
  await clearDB();
});
afterAll(async () => {
  await disconnectReplicaSetDB();
});

const recipeDoc = (title: string, extra: Record<string, unknown> = {}) => ({
  title,
  ingredients: [{ name: 'rice', quantity: 100, unit: 'g' }],
  instructions: ['cook'],
  prepTime: 5,
  cookTime: 10,
  servings: 2,
  difficulty: 'easy' as const,
  ...extra,
});

describe('week + pagination utils', () => {
  it('normalizes week identity to Monday 00:00 UTC', () => {
    expect(normalizeWeekStartDate('2026-04-08').toISOString()).toBe('2026-04-06T00:00:00.000Z');
    expect(normalizeWeekStartDate('2026-04-06T15:30:00.000Z').toISOString()).toBe(
      '2026-04-06T00:00:00.000Z'
    );
    expect(parseWeekStartDate('2026-02-31')).toBeNull();
    expect(parseWeekStartDate('nope')).toBeNull();
  });

  it('resolves the current week in the client timezone / weekStart', () => {
    // Sunday 2026-04-12 20:00 in Los Angeles is already Monday in UTC.
    const now = new Date('2026-04-13T03:00:00.000Z');
    expect(currentWeekStart({ timezone: 'America/Los_Angeles', now }).toISOString()).toBe(
      '2026-04-06T00:00:00.000Z'
    );
    expect(currentWeekStart({ now }).toISOString()).toBe('2026-04-13T00:00:00.000Z');
    // Explicit client weekStart wins, and is normalized.
    expect(currentWeekStart({ weekStartDate: '2026-04-08', now }).toISOString()).toBe(
      '2026-04-06T00:00:00.000Z'
    );
    // Unknown timezone falls back to UTC instead of throwing.
    expect(currentWeekStart({ timezone: 'Not/AZone', now }).toISOString()).toBe(
      '2026-04-13T00:00:00.000Z'
    );
  });

  it('parses limit/offset with page fallback and sane defaults', () => {
    expect(parsePagination({}, 100)).toEqual({ limit: 100, offset: 0, page: 1 });
    expect(parsePagination({ limit: '2', offset: '4' }, 100)).toEqual({
      limit: 2,
      offset: 4,
      page: 3,
    });
    expect(parsePagination({ limit: '2', page: '3' }, 100).offset).toBe(4);
    expect(parsePagination({ limit: 'junk', offset: '-5' }, 20).limit).toBe(20);
  });
});

describe('admin list pagination', () => {
  it('users / deletion requests / suggestions / review / reverify page with total', async () => {
    const users = [];
    for (let i = 0; i < 3; i += 1) {
      users.push(
        await User.create({
          name: `User ${i}`,
          email: `user${i}@example.com`,
          password: 'longpass123',
        })
      );
    }
    const userPage = await listAdminUsers(undefined, { limit: 2, offset: 2 });
    expect(userPage.total).toBe(3);
    expect(userPage.items).toHaveLength(1);
    expect((await listAdminUsers()).items).toHaveLength(3);

    for (const u of users) {
      await DeletionRequest.create({ user: u._id });
    }
    const deletionPage = await listDeletionRequests(undefined, {
      limit: 2,
      offset: 2,
    });
    expect(deletionPage.total).toBe(3);
    expect(deletionPage.items).toHaveLength(1);

    const target = await Recipe.create(recipeDoc('Target Dish'));
    for (let i = 0; i < 3; i += 1) {
      await RecipeSuggestion.create({
        targetRecipeId: target._id,
        suggestedBy: users[0]!._id,
        title: `Suggestion ${i}`,
        ingredients: [{ name: 'rice' }],
        instructions: ['cook'],
        prepTime: 5,
        cookTime: 10,
        servings: 2,
      });
    }
    const suggestionPage = await listRecipeSuggestions(undefined, {
      limit: 2,
      offset: 2,
    });
    expect(suggestionPage.total).toBe(3);
    expect(suggestionPage.items).toHaveLength(1);

    for (let i = 0; i < 3; i += 1) {
      await Recipe.create(
        recipeDoc(`Queued Dish ${i}`, {
          tags: ['needs-review'],
          aiReviewPending: true,
        })
      );
    }
    const reviewPage = await listReviewQueue({ limit: 2, offset: 2 });
    expect(reviewPage.total).toBe(3);
    expect(reviewPage.items).toHaveLength(1);

    const reverify = await getReverifyStatus({ limit: 2, offset: 2 });
    expect(reverify.total).toBe(3);
    expect(reverify.pendingCount).toBe(3);
    expect(reverify.pending).toHaveLength(1);
    expect(reverify.limit).toBe(2);
    expect(reverify.offset).toBe(2);
  });
});

describe('account deletion dangling refs', () => {
  it("clears other users' plan slots, grocery sources and favorites", async () => {
    const owner = await User.create({
      name: 'Owner',
      email: 'owner@example.com',
      password: 'longpass123',
    });
    const other = await User.create({
      name: 'Other',
      email: 'other@example.com',
      password: 'longpass123',
    });
    const recipe = await Recipe.create(recipeDoc('Owner Dish', { createdBy: owner._id }));
    const kept = await Recipe.create(recipeDoc('Kept Dish', { createdBy: other._id }));
    await User.findByIdAndUpdate(other._id, {
      favoriteRecipes: [recipe._id, kept._id],
    });
    const plan = await MealPlan.create({
      user: other._id,
      weekStartDate: new Date('2026-04-06'),
      days: [
        {
          day: 'Monday',
          breakfast: [recipe._id],
          lunch: [kept._id],
          drinks: [recipe._id, kept._id],
          snacks: [recipe._id, kept._id],
        },
        { day: 'Tuesday', dinner: [recipe._id] },
      ],
    });
    const list = await GroceryList.create({
      user: other._id,
      items: [
        {
          ingredient: 'rice',
          checked: false,
          sources: [
            { recipe: recipe._id, title: 'Owner Dish', quantity: 100, unit: 'g' },
            { recipe: kept._id, title: 'Kept Dish', quantity: 50, unit: 'g' },
          ],
        },
      ],
    });

    await deleteUserAccount(String(owner._id), true);

    expect(await Recipe.findById(recipe._id)).toBeNull();
    expect(await User.findById(owner._id)).toBeNull();
    const otherAfter = await User.findById(other._id).lean();
    expect((otherAfter?.favoriteRecipes ?? []).map(String)).toEqual([String(kept._id)]);
    const planAfter = await MealPlan.findById(plan._id).lean();
    expect(planAfter?.days[0]?.breakfast).toEqual([]);
    expect((planAfter?.days[0]?.lunch ?? []).map(String)).toEqual([String(kept._id)]);
    expect((planAfter?.days[0]?.drinks ?? []).map(String)).toEqual([String(kept._id)]);
    expect((planAfter?.days[0]?.snacks ?? []).map(String)).toEqual([String(kept._id)]);
    expect(planAfter?.days[1]?.dinner).toEqual([]);
    const listAfter = await GroceryList.findById(list._id).lean();
    const sources = listAfter?.items[0]?.sources ?? [];
    // Title snapshot stays, recipe id goes; the kept recipe is untouched.
    expect(sources[0]?.title).toBe('Owner Dish');
    expect(sources[0]?.recipe).toBeUndefined();
    expect(String(sources[1]?.recipe)).toBe(String(kept._id));
    expect(new Types.ObjectId(String(kept._id))).toBeTruthy();
  });
});
