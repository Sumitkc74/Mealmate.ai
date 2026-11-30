import { Recipe, slugifyRecipeTitle } from '../models/Recipe';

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

/**
 * Load every recipe's title/slug (oldest first, so the original is the
 * match when several share a title). A plain scan is deliberate: the
 * stored slug cannot be queried for this — manual creates store
 * `slugify(title)-<timestamp>` and AI creates store the bare slug, so
 * neither an equality nor a prefix query on the stored slug identifies
 * a same-title recipe. Recomputing slugify(title) from the title is the
 * only comparison that agrees with how the slug was derived. The
 * library is small (tens of recipes), so this stays cheap.
 */
async function loadTitleSlugs(): Promise<TitleSlug[]> {
  return Recipe.find({})
    .select('_id title slug')
    .sort({ createdAt: 1 })
    .lean();
}

/**
 * The recipe whose title slugifies to the same value as `title`
 * ("Momo" vs "MOMO" vs "Momo!"), or null. `excludeId` keeps an edit
 * from colliding with the recipe being edited.
 */
export async function findDuplicateRecipe(
  title: string,
  excludeId?: string
): Promise<ExistingRecipeRef | null> {
  const bare = slugifyRecipeTitle(title);
  if (!bare) return null;
  const recipes = await loadTitleSlugs();
  const match = recipes.find(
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
