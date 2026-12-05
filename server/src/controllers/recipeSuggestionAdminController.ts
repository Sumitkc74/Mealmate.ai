import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import { Recipe } from '../models/Recipe';
import {
  RecipeSuggestion,
  type RecipeSuggestionStatus,
} from '../models/RecipeSuggestion';
import { listRecipeSuggestions } from '../services/recipeSuggestionAdmin';
import { deriveImageSource } from '../utils/imageSource';
import { findDuplicateRecipe } from '../services/recipeDuplicates';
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
  const suggestions = await listRecipeSuggestions(
    query.status as RecipeSuggestionStatus | undefined
  );
  res.json({ success: true, suggestions });
});

async function loadPendingSuggestion(id: string) {
  const suggestion = await RecipeSuggestion.findById(id);
  if (!suggestion) throw AppError.notFound('No recipe suggestion with that id.');
  if (suggestion.status !== 'pending') {
    throw AppError.badRequest(
      `Only a pending suggestion can be decided — this one is ${suggestion.status}.`
    );
  }
  return suggestion;
}

/**
 * Apply a pending suggestion: copy its fields onto the target existing
 * recipe, title included (an edit suggestion may rename it). The target
 * keeps its slug, _id and createdBy so links and ownership stay stable.
 * A suggested title that another recipe has since taken is a 409, the
 * same guard as a direct edit. Fields the suggestion left empty do not
 * overwrite what is there.
 */
export const applyRecipeSuggestionHandler = asyncHandler<{ id: string }>(
  async (req, res) => {
  const suggestion = await loadPendingSuggestion(req.params.id);
  const target = await Recipe.findById(suggestion.targetRecipeId);
  if (!target) {
    throw AppError.notFound('The recipe this suggestion was for no longer exists.');
  }

  // Staleness: the recipe changed after this suggestion was made, so
  // applying it would silently overwrite the newer edit. Refuse and
  // leave the suggestion pending for the admin to discard (or for a
  // fresh suggestion against the current version). Legacy suggestions
  // without a stored base fall back to their creation time.
  const baseUpdatedAt = suggestion.baseRecipeUpdatedAt ?? suggestion.createdAt;
  const versionChanged =
    suggestion.baseRecipeVersion !== undefined &&
    target.__v !== suggestion.baseRecipeVersion;
  if (versionChanged || target.updatedAt.getTime() > baseUpdatedAt.getTime()) {
    throw AppError.conflict(
      'This suggestion is stale — the recipe has changed since it was suggested. Discard it or ask for a fresh suggestion.'
    );
  }

  const collision = await findDuplicateRecipe(suggestion.title, String(target._id));
  if (collision) {
    throw AppError.conflict(
      `A recipe with this title already exists: ${collision.title}.`,
      { existingRecipe: collision }
    );
  }
  target.title = suggestion.title;

  if (suggestion.ingredients.length > 0) {
    target.ingredients = suggestion.ingredients;
  }
  if (suggestion.instructions.length > 0) {
    target.instructions = suggestion.instructions;
  }
  if (suggestion.imageUrl) {
    target.imageUrl = suggestion.imageUrl;
    target.imageSource =
      deriveImageSource(suggestion.imageUrl) ?? target.imageSource;
  }
  if (suggestion.cuisine !== undefined) target.cuisine = suggestion.cuisine;
  if (suggestion.difficulty !== undefined) target.difficulty = suggestion.difficulty;
  if (suggestion.prepTime !== undefined) target.prepTime = suggestion.prepTime;
  if (suggestion.cookTime !== undefined) target.cookTime = suggestion.cookTime;
  if (suggestion.servings !== undefined) target.servings = suggestion.servings;
  if (suggestion.description !== undefined) target.description = suggestion.description;
  if (suggestion.tags !== undefined) target.tags = suggestion.tags;
  if (suggestion.nutrition !== undefined) target.nutrition = suggestion.nutrition;

  // Re-verify the merged recipe before publishing it: a suggestion was
  // never gatekeeper-checked (duplicate/edit paths hold it unchecked),
  // and the target's stored verification described the old version.
  // A rejection throws, leaving the target and the pending suggestion
  // untouched for the admin to discard.
  const verification = await assertRecipeSafe({
    title: target.title,
    description: target.description,
    cuisine: target.cuisine,
    ingredients: (target.ingredients ?? []).map((i) => ({
      name: i.name,
      quantity: i.quantity,
      unit: i.unit,
    })),
    instructions: target.instructions ?? [],
    prepTime: target.prepTime,
    cookTime: target.cookTime,
    servings: target.servings,
    imageUrl: target.imageUrl,
  });
  target.tags = applyVerificationTag(target.tags, verification.verdict);
  target.verification = toStoredVerification(verification);
  target.aiReviewPending = verification.aiUnavailable === true;
  await target.save();

  suggestion.status = 'applied';
  await suggestion.save();
  void syncRecipesToRag();
  res.json({
    success: true,
    suggestion: { id: String(suggestion._id), status: suggestion.status },
    recipe: { _id: String(target._id), title: target.title, slug: target.slug },
  });
});

/** Discard a pending suggestion — the existing recipe is untouched. */
export const discardRecipeSuggestionHandler = asyncHandler<{ id: string }>(
  async (req, res) => {
  const suggestion = await loadPendingSuggestion(req.params.id);
  suggestion.status = 'discarded';
  await suggestion.save();
  res.json({
    success: true,
    suggestion: { id: String(suggestion._id), status: suggestion.status },
  });
});
