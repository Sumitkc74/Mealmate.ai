import { RecipeSuggestion, type RecipeSuggestionStatus } from '../models/RecipeSuggestion';
import { Recipe } from '../models/Recipe';
import { User } from '../models/User';

/** One recipe suggestion, as the admin list shows it. */
export interface RecipeSuggestionSummary {
  id: string;
  status: RecipeSuggestionStatus;
  createdAt: string;
  updatedAt: string;
  /** Null when the target recipe has since been deleted. */
  targetRecipe: { _id: string; title: string; slug: string } | null;
  targetDeleted: boolean;
  /** True when the target changed after the suggestion was made. */
  stale: boolean;
  /** Null when the suggesting account has since been deleted. */
  suggestedBy: { email: string; name: string } | null;
  /** The submitted recipe, exactly as the user sent it. */
  suggestion: {
    title: string;
    description?: string;
    ingredients: Array<{ name: string; quantity?: number; unit?: string }>;
    instructions: string[];
    cuisine?: string;
    tags: string[];
    prepTime: number;
    cookTime: number;
    servings: number;
    nutrition?: Record<string, number | undefined>;
    imageUrl?: string;
    difficulty: 'easy' | 'medium' | 'hard';
  };
}

/**
 * All recipe suggestions, newest first, capped at 100. There are only a
 * handful in practice, so a plain list (no cursor) is enough; the cap
 * is a guard against an unbounded response.
 */
export async function listRecipeSuggestions(
  status?: RecipeSuggestionStatus
): Promise<RecipeSuggestionSummary[]> {
  const suggestions = await RecipeSuggestion.find(status ? { status } : {})
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
  const targetIds = [...new Set(suggestions.map((s) => String(s.targetRecipeId)))];
  const targets = await Recipe.find({ _id: { $in: targetIds } })
    .select('_id title slug updatedAt __v')
    .lean();
  const targetById = new Map(targets.map((t) => [String(t._id), t]));
  const userIds = [...new Set(suggestions.map((s) => String(s.suggestedBy)))];
  const users = await User.find({ _id: { $in: userIds } })
    .select('email name')
    .lean();
  const userById = new Map(users.map((u) => [String(u._id), u]));
  return suggestions.map((s) => {
    const target = targetById.get(String(s.targetRecipeId));
    const suggester = userById.get(String(s.suggestedBy));
    return {
      id: String(s._id),
      status: s.status,
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
      targetRecipe: target
        ? { _id: String(target._id), title: target.title, slug: target.slug }
        : null,
      targetDeleted: !target,
      stale: target
        ? (s.baseRecipeVersion !== undefined &&
            target.__v !== s.baseRecipeVersion) ||
          target.updatedAt.getTime() >
            (s.baseRecipeUpdatedAt ?? s.createdAt).getTime()
        : false,
      suggestedBy: suggester
        ? { email: suggester.email, name: suggester.name }
        : null,
      suggestion: {
        title: s.title,
        description: s.description,
        ingredients: s.ingredients.map((i) => ({
          name: i.name,
          quantity: i.quantity,
          unit: i.unit,
        })),
        instructions: [...s.instructions],
        cuisine: s.cuisine,
        tags: [...s.tags],
        prepTime: s.prepTime,
        cookTime: s.cookTime,
        servings: s.servings,
        nutrition: s.nutrition ? { ...s.nutrition } : undefined,
        imageUrl: s.imageUrl,
        difficulty: s.difficulty,
      },
    };
  });
}
