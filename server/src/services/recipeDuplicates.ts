import { Types } from 'mongoose';
import { Recipe, slugifyRecipeTitle } from '../models/Recipe';
import { MealPlan } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { RecipeSuggestion } from '../models/RecipeSuggestion';
import { User } from '../models/User';
import { logger } from '../config/logger';

/** The public identity of an existing recipe, for links and messages. */
export interface ExistingRecipeRef {
  _id: string;
  title: string;
  slug: string;
}

function toRef(recipe: TitleSlug): ExistingRecipeRef {
  return {
    _id: String(recipe._id),
    title: recipe.title,
    slug: recipe.slug,
  };
}

interface TitleSlug {
  _id: unknown;
  title: string;
  slug: string;
}

/** True for a Mongo duplicate-key error (unique slug / normalizedTitle). */
export function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 11000;
}

/** All title/slugs, oldest first (similar warnings). */
async function loadTitleSlugs(): Promise<TitleSlug[]> {
  return Recipe.find({}).select('_id title slug').sort({ createdAt: 1 }).lean();
}

/**
 * The recipe whose title slugifies to the same value as `title`, or
 * null. Indexed normalizedTitle lookup first; scan fallback only for
 * rows missing the field (pre-backfill / restore inserts).
 */
export async function findDuplicateRecipe(
  title: string,
  excludeId?: string
): Promise<ExistingRecipeRef | null> {
  const bare = slugifyRecipeTitle(title);
  if (!bare) return null;
  const indexed = await Recipe.findOne({
    normalizedTitle: bare,
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  })
    .select('_id title slug')
    .sort({ createdAt: 1 })
    .lean();
  if (indexed) return toRef(indexed);
  const legacy = await Recipe.find({
    $or: [{ normalizedTitle: { $exists: false } }, { normalizedTitle: null }],
  })
    .select('_id title slug')
    .sort({ createdAt: 1 })
    .lean();
  const match = legacy.find(
    (r) => slugifyRecipeTitle(r.title) === bare && String(r._id) !== excludeId
  );
  return match ? toRef(match) : null;
}

/**
 * Recipes whose title slug contains the new slug or vice versa
 * ("Momo" vs "Momo Soup", "Chicken Tikka" vs "Chicken Tikka Masala") —
 * near-matches that are worth a warning but not a block. The exact
 * match is excluded (it is handled separately), and the list is capped
 * at 3. Slugs shorter than 3 characters never warn: a 1–2 letter
 * substring ("pi" in "pizza") would flag nearly everything.
 */
export async function findSimilarRecipes(
  title: string,
  excludeId?: string,
  limit = 3
): Promise<ExistingRecipeRef[]> {
  const bare = slugifyRecipeTitle(title);
  if (!bare || bare.length < 3) return [];
  const recipes = await loadTitleSlugs();
  const similar: ExistingRecipeRef[] = [];
  for (const r of recipes) {
    if (similar.length >= limit) break;
    if (String(r._id) === excludeId) continue;
    const candidate = slugifyRecipeTitle(r.title);
    if (!candidate || candidate.length < 3 || candidate === bare) continue;
    if (candidate.includes(bare) || bare.includes(candidate)) {
      similar.push(toRef(r));
    }
  }
  return similar;
}

/** Repoint refs to a duplicate at the keeper, then delete the duplicate. */
async function foldDuplicateIntoKeeper(
  keeperId: Types.ObjectId,
  duplicateId: Types.ObjectId
): Promise<void> {
  const plans = await MealPlan.find({
    $or: [
      { 'days.breakfast': duplicateId },
      { 'days.lunch': duplicateId },
      { 'days.dinner': duplicateId },
      { 'days.snacks': duplicateId },
    ],
  });
  for (const plan of plans) {
    for (const day of plan.days) {
      if (String(day.breakfast) === String(duplicateId)) day.breakfast = keeperId;
      if (String(day.lunch) === String(duplicateId)) day.lunch = keeperId;
      if (String(day.dinner) === String(duplicateId)) day.dinner = keeperId;
      day.snacks = [
        ...new Map(
          (day.snacks ?? [])
            .map((id) => (String(id) === String(duplicateId) ? keeperId : id))
            .map((id) => [String(id), id] as const)
        ).values(),
      ];
    }
    await plan.save();
  }
  await GroceryList.updateMany(
    { 'items.sources.recipe': duplicateId },
    { $set: { 'items.$[].sources.$[s].recipe': keeperId }, $inc: { __v: 1 } },
    { arrayFilters: [{ 's.recipe': duplicateId }] }
  );
  await RecipeSuggestion.updateMany(
    { targetRecipeId: duplicateId },
    { $set: { targetRecipeId: keeperId }, $inc: { __v: 1 } }
  );
  const favoriters = await User.find({ favoriteRecipes: duplicateId }).select(
    '_id favoriteRecipes'
  );
  for (const user of favoriters) {
    const next = [
      ...new Map(
        (user.favoriteRecipes ?? []).map((id) => {
          const mapped = String(id) === String(duplicateId) ? keeperId : (id as Types.ObjectId);
          return [String(mapped), mapped] as const;
        })
      ).values(),
    ];
    await User.updateOne({ _id: user._id }, { $set: { favoriteRecipes: next } });
  }
  await Recipe.deleteOne({ _id: duplicateId });
}

/**
 * Prepare for the normalizedTitle unique index, mirroring the grocery
 * pattern: fold pre-existing same-title duplicates into the oldest
 * recipe (repointing refs) and backfill normalizedTitle from the same
 * initial scan. Recipe autoIndex is off so Mongoose cannot race this.
 * Must complete before listen (server.ts); index creation is separate
 * so it can run alongside the independent grocery index build.
 * Idempotent.
 */
export async function prepareRecipeIndexes(): Promise<{
  backfilled: number;
  consolidated: number;
}> {
  const recipes = await Recipe.find({})
    .select('_id title normalizedTitle')
    .sort({ createdAt: 1 })
    .lean();
  const groups = new Map<string, typeof recipes>();
  for (const recipe of recipes) {
    const bare = slugifyRecipeTitle(recipe.title);
    if (!bare) continue;
    const group = groups.get(bare) ?? [];
    group.push(recipe);
    groups.set(bare, group);
  }
  let consolidated = 0;
  const consolidatedIds = new Set<string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const [keeper, ...duplicates] = group as [
      (typeof recipes)[number],
      ...(typeof recipes)[number][],
    ];
    for (const duplicate of duplicates) {
      consolidatedIds.add(String(duplicate._id));
      await Recipe.updateOne({ _id: duplicate._id }, { $unset: { normalizedTitle: '' } });
      await foldDuplicateIntoKeeper(keeper._id as Types.ObjectId, duplicate._id as Types.ObjectId);
      consolidated += 1;
      logger.info(
        { keeper: String(keeper._id), duplicate: String(duplicate._id), title: keeper.title },
        'Consolidated duplicate-title recipe into oldest'
      );
    }
  }
  let backfilled = 0;
  for (const recipe of recipes) {
    if (consolidatedIds.has(String(recipe._id))) continue;
    const bare = slugifyRecipeTitle(recipe.title);
    if (!bare || recipe.normalizedTitle === bare) continue;
    const result = await Recipe.updateOne(
      { _id: recipe._id, title: recipe.title },
      { $set: { normalizedTitle: bare } }
    );
    if (result.modifiedCount > 0) backfilled += 1;
  }
  return { backfilled, consolidated };
}

/** Build recipe indexes after prepareRecipeIndexes has made data safe. */
export async function createRecipeIndexes(): Promise<void> {
  await Recipe.createIndexes();
}

/** Prepare recipe data, then build its indexes. */
export async function ensureRecipeIndexes(): Promise<{
  backfilled: number;
  consolidated: number;
}> {
  const result = await prepareRecipeIndexes();
  await createRecipeIndexes();
  return result;
}
