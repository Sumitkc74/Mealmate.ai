import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import { Recipe, slugifyRecipeTitle } from '../models/Recipe';
import { RecipeSuggestion, type RecipeSuggestionStatus } from '../models/RecipeSuggestion';
import { listRecipeSuggestions } from '../services/recipeSuggestionAdmin';
import { parsePagination } from '../utils/pagination';
import { deriveImageSource, normalizeImageCredit } from '../utils/imageSource';
import { findDuplicateRecipe, isDuplicateKeyError } from '../services/recipeDuplicates';
import { syncRecipesToRag } from '../services/ragSync';
import {
  assertRecipeSafe,
  applyVerificationTag,
  toStoredVerification,
} from '../services/recipeVerifier';

/**
 * Admin recipe-suggestion list. A duplicate submission never becomes a
 * second public recipe, and a regular user's edit never applies
 * directly — both land here, and the admin either applies the
 * suggestion onto the existing recipe or discards it.
 */
export const getRecipeSuggestions = asyncHandler(async (req, res) => {
  const query = req.query as Record<string, string | undefined>;
  const { items: suggestions, total, limit, offset } =
    await listRecipeSuggestions(
      query.status as RecipeSuggestionStatus | undefined,
      parsePagination(query, 100)
    );
  res.json({ success: true, suggestions, total, limit, offset });
});

const CLAIM_TTL_MS = 5 * 60 * 1000;

function noLiveClaim(now: Date) {
  return {
    $or: [
      { claimToken: { $exists: false } },
      { claimToken: null },
      { claimExpiresAt: { $lte: now } },
    ],
  };
}

async function decisionConflict(id: string): Promise<never> {
  const suggestion = await RecipeSuggestion.findById(id).select('status').lean();
  if (!suggestion) throw AppError.notFound('No recipe suggestion with that id.');
  if (suggestion.status !== 'pending') {
    throw AppError.badRequest(
      `Only a pending suggestion can be decided — this one is ${suggestion.status}.`
    );
  }
  throw AppError.conflict('This suggestion is already being decided. Try again shortly.');
}

async function releaseClaim(id: string, token: string): Promise<void> {
  await RecipeSuggestion.updateOne(
    { _id: id, status: 'pending', claimToken: token },
    { $unset: { claimToken: '', claimedAt: '', claimExpiresAt: '' } }
  ).catch(() => undefined);
}

/**
 * Apply a pending suggestion onto the target recipe, title included.
 * The suggestion is atomically claimed first (a concurrent apply or
 * discard loses), verification runs under the claim, and the target
 * update + suggestion decision commit in one transaction — the target
 * update is version-conditional, so a concurrent edit aborts the whole
 * apply instead of being overwritten. Any failure releases the claim
 * and leaves the suggestion pending.
 */
export const applyRecipeSuggestionHandler = asyncHandler<{ id: string }>(async (req, res) => {
  const token = randomUUID();
  const now = new Date();
  const suggestion = await RecipeSuggestion.findOneAndUpdate(
    { _id: req.params.id, status: 'pending', ...noLiveClaim(now) },
    {
      $set: {
        claimToken: token,
        claimedAt: now,
        claimExpiresAt: new Date(now.getTime() + CLAIM_TTL_MS),
      },
      $inc: { __v: 1 },
    },
    { new: true }
  );
  if (!suggestion) await decisionConflict(req.params.id);
  const claimed = suggestion as NonNullable<typeof suggestion>;

  try {
    const target = await Recipe.findById(claimed.targetRecipeId);
    if (!target) {
      throw AppError.notFound('The recipe this suggestion was for no longer exists.');
    }
    const baseUpdatedAt = claimed.baseRecipeUpdatedAt ?? claimed.createdAt;
    const versionChanged =
      claimed.baseRecipeVersion !== undefined && target.__v !== claimed.baseRecipeVersion;
    if (versionChanged || target.updatedAt.getTime() > baseUpdatedAt.getTime()) {
      throw AppError.conflict(
        'This suggestion is stale — the recipe has changed since it was suggested. Discard it or ask for a fresh suggestion.'
      );
    }
    const collision = await findDuplicateRecipe(claimed.title, String(target._id));
    if (collision) {
      throw AppError.conflict(`A recipe with this title already exists: ${collision.title}.`, {
        existingRecipe: collision,
      });
    }

    const merged = {
      title: claimed.title,
      ingredients: claimed.ingredients.length > 0 ? claimed.ingredients : target.ingredients,
      instructions: claimed.instructions.length > 0 ? claimed.instructions : target.instructions,
      imageUrl: claimed.imageUrl ?? target.imageUrl,
      imageSource: claimed.imageUrl
        ? (deriveImageSource(claimed.imageUrl) ?? target.imageSource)
        : target.imageSource,
      imageCredit:
        claimed.imageUrl && claimed.imageUrl !== target.imageUrl
          ? normalizeImageCredit(claimed.imageCredit)
          : normalizeImageCredit(claimed.imageCredit) ?? target.imageCredit,
      cuisine: claimed.cuisine ?? target.cuisine,
      difficulty: claimed.difficulty ?? target.difficulty,
      prepTime: claimed.prepTime ?? target.prepTime,
      cookTime: claimed.cookTime ?? target.cookTime,
      servings: claimed.servings ?? target.servings,
      description: claimed.description ?? target.description,
      tags: claimed.tags ?? target.tags,
      nutrition: claimed.nutrition ?? target.nutrition,
    };

    const verification = await assertRecipeSafe({
      title: merged.title,
      description: merged.description,
      cuisine: merged.cuisine,
      ingredients: (merged.ingredients ?? []).map((i) => ({
        name: i.name,
        quantity: i.quantity,
        unit: i.unit,
      })),
      instructions: merged.instructions ?? [],
      prepTime: merged.prepTime,
      cookTime: merged.cookTime,
      servings: merged.servings,
      imageUrl: merged.imageUrl,
    });

    const normalizedTitle = slugifyRecipeTitle(merged.title);
    const session = await mongoose.startSession();
    let updatedTarget: InstanceType<typeof Recipe> | undefined;
    try {
      await session.withTransaction(async () => {
        updatedTarget =
          (await Recipe.findOneAndUpdate(
            { _id: target._id, __v: target.__v ?? 0 },
            {
              $set: {
                ...merged,
                ...(normalizedTitle ? { normalizedTitle } : {}),
                tags: applyVerificationTag(merged.tags, verification.verdict),
                verification: toStoredVerification(verification),
                aiReviewPending: verification.aiUnavailable === true,
              },
              ...(normalizedTitle ? {} : { $unset: { normalizedTitle: '' } }),
              $inc: { __v: 1 },
            },
            { new: true, session }
          )) ?? undefined;
        if (!updatedTarget) {
          throw AppError.conflict(
            'This suggestion is stale — the recipe has changed since it was suggested. Discard it or ask for a fresh suggestion.'
          );
        }
        const decided = await RecipeSuggestion.findOneAndUpdate(
          { _id: claimed._id, status: 'pending', claimToken: token },
          {
            $set: { status: 'applied' },
            $unset: { claimToken: '', claimedAt: '', claimExpiresAt: '' },
            $inc: { __v: 1 },
          },
          { new: true, session }
        );
        if (!decided) {
          throw AppError.conflict('This suggestion is already being decided. Try again shortly.');
        }
      });
    } finally {
      await session.endSession();
    }
    void syncRecipesToRag();
    res.json({
      success: true,
      suggestion: { id: String(claimed._id), status: 'applied' },
      recipe: {
        _id: String(target._id),
        title: updatedTarget?.title ?? merged.title,
        slug: updatedTarget?.slug ?? target.slug,
      },
    });
  } catch (err) {
    await releaseClaim(req.params.id, token);
    if (isDuplicateKeyError(err)) {
      const collision = await findDuplicateRecipe(claimed.title, String(claimed.targetRecipeId));
      throw AppError.conflict(
        collision
          ? `A recipe with this title already exists: ${collision.title}.`
          : 'A recipe with this title already exists.',
        collision ? { existingRecipe: collision } : undefined
      );
    }
    if (
      (err instanceof Error && err.name === 'VersionError') ||
      (err as { code?: unknown })?.code === 112
    ) {
      throw AppError.conflict('Recipe changed while applying. Please try again.');
    }
    throw err;
  }
});

/** Discard a pending suggestion — atomic claim, recipe untouched. */
export const discardRecipeSuggestionHandler = asyncHandler<{ id: string }>(async (req, res) => {
  const now = new Date();
  const suggestion = await RecipeSuggestion.findOneAndUpdate(
    { _id: req.params.id, status: 'pending', ...noLiveClaim(now) },
    {
      $set: { status: 'discarded' },
      $unset: { claimToken: '', claimedAt: '', claimExpiresAt: '' },
      $inc: { __v: 1 },
    },
    { new: true }
  );
  if (!suggestion) await decisionConflict(req.params.id);
  res.json({
    success: true,
    suggestion: { id: String(suggestion?._id), status: 'discarded' },
  });
});
