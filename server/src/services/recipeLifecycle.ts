import mongoose, { Types } from 'mongoose';
import { Recipe } from '../models/Recipe';

type RecipeDocument = NonNullable<Awaited<ReturnType<typeof Recipe.findById>>>;
import { MealPlan, MEAL_PLAN_SLOTS, normalizeSlotIds } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { User } from '../models/User';
import { RecipeTombstone } from '../models/RecipeTombstone';
import { UserNotice, type IUserNotice } from '../models/UserNotice';
import { syncRecipesToRag } from './ragSync';
import { isMailConfigured, sendRecipeNoticeEmail } from './mailer';
import { logger } from '../config/logger';

export const RECIPE_DELETION_GRACE_DAYS = 30;

/**
 * A deletion claim expires: if the worker dies after claiming but
 * before the delete commits, a later sweep (or a cancel) must not be
 * blocked by the stranded claim forever.
 */
export const RECIPE_DELETION_CLAIM_TTL_MS = 15 * 60 * 1000;

/** Unclaimed, or claimed so long ago the claimer is presumed dead. */
export function deletionClaimableFilter(now = new Date()) {
  return {
    $or: [
      { deletionClaimedAt: null },
      { deletionClaimedAt: { $lte: new Date(now.getTime() - RECIPE_DELETION_CLAIM_TTL_MS) } },
    ],
  };
}

function formatDate(d: Date): string {
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

/** Users who favorited or planned this recipe (one entry per user). */
export async function affectedRecipeUsers(
  recipeId: Types.ObjectId,
  excludeUserId?: string
): Promise<Array<{ _id: Types.ObjectId; email?: string }>> {
  const [favoriters, plans] = await Promise.all([
    User.find({ favoriteRecipes: recipeId }).select('_id email').lean(),
    MealPlan.find({ $or: MEAL_PLAN_SLOTS.map((slot) => ({ [`days.${slot}`]: recipeId })) })
      .select('user')
      .lean(),
  ]);
  const ids = new Map<string, Types.ObjectId>();
  for (const u of favoriters) ids.set(String(u._id), u._id);
  for (const p of plans) if (p.user) ids.set(String(p.user), p.user);
  if (excludeUserId) ids.delete(excludeUserId);
  if (ids.size === 0) return [];
  const users = await User.find({ _id: { $in: [...ids.values()] } })
    .select('_id email')
    .lean();
  return users.map((u) => ({ _id: u._id, email: u.email }));
}

/**
 * One in-app notice per affected user per action, plus email for
 * archive / scheduled deletion. Best-effort: a mail failure never
 * undoes the admin action. No notification preferences exist yet.
 */
export async function notifyRecipeLifecycle(args: {
  recipe: RecipeDocument;
  type: IUserNotice['type'];
  actorId?: string;
  email: boolean;
}): Promise<number> {
  const { recipe, type, actorId, email } = args;
  const deleteAt = recipe.deletionScheduledAt ?? null;
  const message =
    type === 'recipe-archived'
      ? `"${recipe.title}" was archived. It no longer shows in the recipe library, but it still works in your favorites and meal plans.`
      : type === 'recipe-deletion-scheduled'
        ? `"${recipe.title}" will be deleted on ${deleteAt ? formatDate(deleteAt) : 'the scheduled date'} and removed from your favorites and meal plans. Until then it no longer shows in the recipe library.`
        : `"${recipe.title}" will not be deleted after all. The recipe is back as it was.`;
  const recipients = await affectedRecipeUsers(recipe._id, actorId);
  if (recipients.length === 0) return 0;
  await UserNotice.insertMany(
    recipients.map((u) => ({
      user: u._id,
      type,
      recipeId: recipe._id,
      recipeTitle: recipe.title,
      message,
      deleteAt,
    }))
  );
  if (email && isMailConfigured()) {
    for (const u of recipients) {
      if (!u.email) continue;
      try {
        await sendRecipeNoticeEmail(u.email, recipe.title, message);
      } catch (err) {
        logger.error({ err, userId: String(u._id) }, 'Recipe notice email failed');
      }
    }
  }
  return recipients.length;
}

/**
 * Hard delete with dangling-ref cleanup (plans, grocery sources,
 * favorites) and a tombstone so a backup restore cannot resurrect it.
 */
export async function hardDeleteRecipe(recipe: RecipeDocument): Promise<void> {
  const recipeId = recipe._id;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const plans = await MealPlan.find({
        $or: MEAL_PLAN_SLOTS.map((slot) => ({ [`days.${slot}`]: recipeId })),
      }).session(session);
      for (const plan of plans) {
        for (const day of plan.days) {
          for (const slot of MEAL_PLAN_SLOTS) {
            day[slot] = normalizeSlotIds(day[slot]).filter(
              (id) => String(id) !== String(recipeId)
            );
          }
        }
        await plan.save({ session });
      }
      await GroceryList.updateMany(
        { 'items.sources.recipe': recipeId },
        { $unset: { 'items.$[].sources.$[s].recipe': '' }, $inc: { __v: 1 } },
        { arrayFilters: [{ 's.recipe': recipeId }], session }
      );
      await User.updateMany(
        { favoriteRecipes: recipeId },
        { $pull: { favoriteRecipes: recipeId } },
        { session }
      );
      await RecipeTombstone.updateOne(
        { _id: recipeId },
        { $set: { title: recipe.title, deletedAt: new Date() } },
        { upsert: true, session }
      );
      await Recipe.deleteOne({ _id: recipeId }, { session });
    });
  } finally {
    await session.endSession();
  }
  // Search-index sync only after the transaction commits.
  void syncRecipesToRag();
}

/** Delete recipes whose scheduled date has passed. Startup + 10-min timer. */
export async function processDueRecipeDeletions(now = new Date()): Promise<number> {
  const due = await Recipe.find({
    deletionScheduledAt: { $ne: null, $lte: now },
    ...deletionClaimableFilter(now),
  }).select('_id');
  let deleted = 0;
  for (const { _id } of due) {
    // Atomically claim only if still due and unclaimed (or the prior
    // claim expired after a restart): a cancel that landed after the
    // due list was read wins, and vice versa.
    const claimedAt = now;
    const recipe = await Recipe.findOneAndUpdate(
      {
        _id,
        deletionScheduledAt: { $ne: null, $lte: now },
        ...deletionClaimableFilter(now),
      },
      { $set: { deletionClaimedAt: claimedAt } },
      { new: true }
    );
    if (!recipe) continue;
    try {
      await hardDeleteRecipe(recipe);
      deleted += 1;
    } catch (err) {
      // Release only our own claim: if it expired and another worker
      // re-claimed meanwhile, clearing theirs would reopen the race.
      await Recipe.updateOne(
        { _id, deletionClaimedAt: claimedAt },
        { $set: { deletionClaimedAt: null } }
      );
      logger.error({ err, recipeId: String(_id) }, 'Scheduled recipe deletion failed');
    }
  }
  return deleted;
}
