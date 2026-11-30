import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import { Recipe } from '../models/Recipe';
import {
  RecipeSuggestion,
  type RecipeSuggestionStatus,
} from '../models/RecipeSuggestion';
import { listRecipeSuggestions } from '../services/recipeSuggestionAdmin';
import { deriveImageSource } from '../utils/imageSource';

/**
 * Admin recipe-suggestion list. A duplicate submission never becomes a
 * second public recipe — it lands here, and the admin either applies it
 * onto the existing recipe or discards it.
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
 * Apply a pending suggestion: copy its content fields onto the target
 * existing recipe. The target keeps its title, slug, _id and createdBy —
 * only the content (ingredients, instructions, image, times, cuisine,
 * difficulty, servings, description, tags, nutrition) is replaced.
 * Fields the suggestion left empty do not overwrite what is there.
 */
export const applyRecipeSuggestionHandler = asyncHandler<{ id: string }>(
  async (req, res) => {
  const suggestion = await loadPendingSuggestion(req.params.id);
  const target = await Recipe.findById(suggestion.targetRecipeId);
  if (!target) {
    throw AppError.notFound('The recipe this suggestion was for no longer exists.');
  }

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
  await target.save();

  suggestion.status = 'applied';
  await suggestion.save();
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
