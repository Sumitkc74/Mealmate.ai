import { z } from 'zod';
import { Router } from 'express';
import { protect, optionalProtect, requireRole } from '../middleware/authMiddleware';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import { User } from '../models/User';
import { Recipe, RECIPE_VISIBLE_FILTER, type IRecipeIngredient } from '../models/Recipe';
import type { Types } from 'mongoose';
import {
  generateWeekPlan,
  getAssistantReply,
  getAssistantStream,
  getCapabilities,
  getKnowledgePairings,
  getKnowledgeSubstitutes,
  getRecipeFootprint,
  computeRecipeFootprints,
  getRecommendations,
  getSimilarRecipes,
  searchRecipesByMeaning,
  listExperiments,
  agentChat,
  parsePantryImage,
  parsePantryText,
  recordInteractions,
  ragSuggest,
  ragQuery,
  type PlannerObjective,
  type RecommendStrategy,
} from '../services/aiClient';
import { applyChatActions } from '../services/chatActions';
import { publicRecipe } from '../controllers/recipeController';
import { findAllergyConflict, mergeAllergies } from '../utils/allergens';
import { combineTimeCaps, findDietaryConflict, parseSearchIntent } from '../utils/dietary';
import { freshPantryNames, pantryMatchFor, type PantryEntryLike } from '../utils/pantryMatch';
import { keywordRank } from '../utils/semanticFallback';
import {
  evaluateSoftConstraints,
  keptLabels,
  missesOnlyRelaxed,
  normalizeRelaxRequest,
  parseRelaxQuery,
} from '../utils/searchAlternatives';
import { isSubstitutionSafe } from '../utils/substitutionSafety';
import { logger } from '../config/logger';
import { aiCostLimiter } from '../middleware/aiCostLimiter';
import { MEAL_PLAN_SLOTS, MAX_RECIPES_PER_SLOT, type MealPlanSlot } from '../models/MealPlan';

const router = Router();

const STRATEGIES = ['tfidf', 'lsa', 'collab', 'hybrid'] as const;
const OBJECTIVES = ['balanced', 'eco', 'budget', 'pantry'] as const;

const recommendSchema = z.object({
  ingredients: z.array(z.string().trim().min(1)).optional(),
  // Full pantry entries (guest local pantry) so database suggestions
  // use the same quantity-aware pantry percent as the recipe card.
  pantry: z
    .array(
      z.object({
        ingredient: z.string().trim().min(1).max(100),
        quantity: z.union([z.string().trim().max(50), z.number()]).optional(),
        unit: z.string().trim().max(50).optional(),
        expiresAt: z.string().trim().max(50).optional(),
      })
    )
    .max(200)
    .optional(),
  dietary_preferences: z.array(z.string().trim()).optional(),
  // Guests keep allergies locally and send them explicitly; signed-in
  // callers may omit this and their profile allergies are used instead.
  allergies: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  top_k: z.number().int().min(1).max(50).default(10),
  /** When true, fall back to the authenticated user's pantry if no ingredients provided. */
  usePantry: z.boolean().default(true),
  strategy: z.enum(STRATEGIES).default('hybrid'),
  liked_recipe_ids: z.array(z.string().trim().min(1)).max(50).optional(),
  scope: z.enum(['database', 'ai', 'all']).optional(),
});

/** Popular starter recipes for callers with no pantry, preferences, or likes (notably guests). */
function starterResults(
  dbRecipes: Array<{
    _id: unknown;
    slug?: string;
    title: string;
    imageUrl?: string;
    prepTime?: number;
    cookTime?: number;
    servings?: number;
    cuisine?: string;
    difficulty?: string;
  }>,
  topK: number
) {
  return dbRecipes.slice(0, topK).map((d) => ({
    _id: String(d._id),
    recipe_id: d.slug || String(d._id),
    title: d.title,
    // No match was computed for starters: null, not a placeholder score.
    score: null,
    relevance_score: null,
    availability_score: null,
    matched_ingredients: [] as string[],
    reason: 'Popular in the recipe library',
    imageUrl: d.imageUrl,
    prepTime: d.prepTime,
    cookTime: d.cookTime,
    servings: d.servings,
    cuisine: d.cuisine,
    difficulty: d.difficulty,
    inDatabase: true,
  }));
}

router.post(
  '/recipes/recommend',
  optionalProtect,
  aiCostLimiter,
  validate({ body: recommendSchema }),
  asyncHandler(async (req, res) => {
    const {
      ingredients,
      pantry: bodyPantry,
      dietary_preferences,
      allergies: bodyAllergies,
      top_k,
      usePantry,
      strategy,
      liked_recipe_ids,
      scope,
    } = req.body as z.infer<typeof recommendSchema>;

    // AI recommendations need an account (same rule as AI generation);
    // only the local database/pantry comparison is open to guests.
    if (scope !== 'database' && !req.user) {
      throw AppError.unauthorized('Sign in to use AI suggestions.');
    }

    let ings = ingredients ?? [];
    // Quantity-aware pantry for the shared percent formula; bare
    // ingredient names are unknown-quantity entries (name-only credit,
    // exactly as the card treats a pantry item with no quantity).
    let pantryItems: PantryEntryLike[] = bodyPantry ?? ings.map((ingredient) => ({ ingredient }));
    let prefs = dietary_preferences;
    let allergies: string[] = bodyAllergies ?? [];

    // Single consolidated database query if user profile data is needed.
    // Profile allergies always merge in for signed-in users — an empty
    // payload list must not override them and screen nothing.
    if (req.user) {
      const user = await User.findById(req.user.sub);
      if (ings.length === 0 && usePantry) {
        ings = freshPantryNames(user?.pantry);
        if (!bodyPantry) {
          pantryItems = (user?.pantry ?? []).map((p) => ({
            ingredient: p.ingredient,
            quantity: p.quantity,
            unit: p.unit,
            expiresAt: p.expiresAt,
          }));
        }
      }
      prefs = prefs ?? user?.dietaryPreferences ?? [];
      allergies = mergeAllergies(user?.allergies, bodyAllergies);
    }

    const hasPrefs = prefs && prefs.length > 0;
    const hasLikes = liked_recipe_ids && liked_recipe_ids.length > 0;

    // Fetch recipes currently present in MongoDB, then screen allergies
    // with the shared expansion (dairy -> milk/cheese/..., peanuts ->
    // peanut, tree-nuts -> almond/..., alliums -> garlic/...). The old
    // raw-substring regex matched none of those presets, and whole-word
    // matching avoids egg->eggplant / milk->coconut milk over-matches.
    const allDbRecipes = await Recipe.find({ ...RECIPE_VISIBLE_FILTER }).lean();
    // Allergies and hard diets (vegan/vegetarian/pescatarian/
    // gluten-free/dairy-free) both hard-exclude; other preferences
    // only rank. Screening here covers database, AI-constrained and
    // fallback results alike.
    const dbRecipes = allDbRecipes.filter((r) => {
      const names = (r.ingredients ?? []).map((i) => (typeof i === 'string' ? i : i.name));
      return !findAllergyConflict(names, allergies) && !findDietaryConflict(names, prefs);
    });

    // ─── Scope: Database ───
    // Directly suggest recipes present in database by comparing user pantry and recipe ingredients list
    if (scope === 'database') {
      if (dbRecipes.length === 0) {
        res.json({
          success: true,
          count: 0,
          strategy: 'database',
          results: [],
        });
        return;
      }
      // No pantry, preferences, or likes — pantry comparison would score
      // every recipe low (guests have no pantry; a signed-in user with an
      // empty pantry is in the same boat). Show the popular starters
      // instead, matching the non-database branch below.
      if (ings.length === 0 && pantryItems.length === 0 && !hasPrefs && !hasLikes) {
        const starters = starterResults(dbRecipes, top_k);
        res.json({
          success: true,
          count: starters.length,
          strategy: 'starter',
          results: starters,
        });
        return;
      }
      const topItems = rankDbRecipes(dbRecipes, pantryItems, top_k, prefs);
      res.json({
        success: true,
        count: topItems.length,
        strategy: 'database',
        results: topItems,
      });
      return;
    }

    const dbPayload = dbRecipes.map((r) => ({
      id: r.slug || String(r._id),
      title: r.title,
      cuisine: r.cuisine ?? '',
      ingredients: (r.ingredients || []).map((i) => i.name),
      tags: r.tags ?? [],
      instructions: r.instructions ?? [],
      prep_time: r.prepTime,
      cook_time: r.cookTime,
    }));

    // If completely empty (no pantry items, no dietary preferences, no liked recipes),
    // deliver popular starter recipes from MongoDB rather than failing with 400.
    if (
      ings.length === 0 &&
      pantryItems.length === 0 &&
      !hasPrefs &&
      !hasLikes &&
      strategy !== 'collab'
    ) {
      if (dbRecipes.length > 0) {
        const starters = starterResults(dbRecipes, top_k);
        res.json({
          success: true,
          count: starters.length,
          strategy: 'starter',
          results: starters,
        });
        return;
      }
    }

    const dbSlugs = new Set(dbRecipes.map((r) => r.slug).filter(Boolean));
    const dbIds = new Set(dbRecipes.map((r) => String(r._id)));
    const dbTitles = new Set(dbRecipes.map((r) => r.title.toLowerCase().trim()));
    const allDbExcludes = Array.from(new Set([...dbSlugs, ...dbIds]));

    try {
      // For AI generated recipes (scope: 'ai' or default), run the recommendation implemented previously:
      // Calls the AI microservice ML engine (TF-IDF + LSA + Collab hybrid)
      const result = await getRecommendations({
        ingredients: ings,
        dietary_preferences: prefs,
        allergies,
        top_k: scope === 'ai' ? Math.max(top_k + dbRecipes.length, 12) : top_k,
        strategy: strategy as RecommendStrategy,
        liked_recipe_ids,
        // When scope is 'ai', tell recommender to exclude items already present in database
        exclude_recipe_ids: scope === 'ai' && allDbExcludes.length > 0 ? allDbExcludes : undefined,
        // Only constrain to database recipes if scope is NOT 'ai'
        recipes: scope !== 'ai' && dbPayload.length > 0 ? dbPayload : undefined,
      });

      // When scope is 'ai', strictly filter out any recipe already present in the database (by slug, id, or title)
      if (scope === 'ai') {
        const newOnly = result.results
          .filter((r) => {
            // Hard-exclude saved-allergy conflicts whatever the AI
            // service returned (title/matched ingredients are the
            // signal available for dataset-only recipes).
            const names = [r.title, ...(r.matched_ingredients ?? [])];
            if (findAllergyConflict(names, allergies)) return false;
            // Hard diets are mandatory too, not just allergies.
            if (findDietaryConflict(names, prefs)) return false;
            if (dbSlugs.has(r.recipe_id)) return false;
            if (dbIds.has(r.recipe_id)) return false;
            if (dbTitles.has(r.title.toLowerCase().trim())) return false;
            return true;
          })
          .map((r) => ({
            ...r,
            inDatabase: false,
          }))
          .slice(0, top_k);

        res.json({
          ...result,
          count: newOnly.length,
          results: newOnly,
        });
        return;
      }

      const hydrated = await hydrateBySlug(result.results.map((r) => r.recipe_id));
      const hasDbRecipes = dbRecipes.length > 0;

      // Filter to database recipes only if scope !== 'ai' and recipes exist.
      // Hard-exclude saved-allergy conflicts: hydration can resurrect a
      // recipe the database screen already removed, so re-check the
      // stored ingredients (title/matched for unhydrated results).
      const screenedResults = result.results.filter((r) => {
        const item = hydrated.get(r.recipe_id);
        const names = item ? item.ingredientNames : [r.title, ...(r.matched_ingredients ?? [])];
        return !findAllergyConflict(names, allergies) && !findDietaryConflict(names, prefs);
      });
      const filtered = hasDbRecipes
        ? screenedResults.filter((r) => hydrated.has(r.recipe_id))
        : screenedResults;

      const enriched = filtered.map((r) => {
        const item = hydrated.get(r.recipe_id);
        // Availability from the same quantity-aware pantry formula
        // the recipe card uses; relevance stays the AI match score.
        const match = item
          ? pantryMatchFor(
              { ingredients: item.ingredientNames.map((name) => ({ name })) },
              pantryItems
            )
          : null;
        return {
          ...r,
          relevance_score: r.relevance_score ?? r.score,
          availability_score: pantryItems.length > 0 && match ? match.percent / 100 : null,
          _id: item?._id,
          imageUrl: item?.imageUrl,
          prepTime: item?.prepTime,
          cookTime: item?.cookTime,
          servings: item?.servings,
          cuisine: item?.cuisine,
          difficulty: item?.difficulty,
          inDatabase: Boolean(item?._id),
        };
      });

      // If scope is not 'ai' and no DB matches found, fallback to database pantry comparison
      if (hasDbRecipes && enriched.length === 0) {
        const topItems = rankDbRecipes(dbRecipes, pantryItems, top_k, prefs);
        res.json({
          success: true,
          count: topItems.length,
          strategy: 'database',
          results: topItems,
        });
        return;
      }

      res.json({ ...result, count: enriched.length, results: enriched });
    } catch {
      // Infallible fallback: If recipes exist in MongoDB, rank and return them
      // so users never see an AI outage error when database recipes are available.
      if (dbRecipes.length > 0) {
        const topItems = rankDbRecipes(dbRecipes, pantryItems, top_k, prefs);
        res.json({
          success: true,
          count: topItems.length,
          strategy: 'database',
          results: topItems,
        });
        return;
      }
      throw new AppError(
        'That AI feature is unavailable right now. Please try again in a moment.',
        503
      );
    }
  })
);

/**
 * Minimal shape of a lean Recipe document used for pantry ranking.
 * Ingredients are string | object because older catalog rows may store
 * plain strings, while current rows store { name, quantity, unit }.
 */
interface PantryRankRecipe {
  _id: Types.ObjectId;
  slug: string;
  title: string;
  ingredients: Array<string | IRecipeIngredient>;
  imageUrl?: string;
  prepTime: number;
  cookTime: number;
  servings: number;
  cuisine?: string;
  tags?: string[];
  difficulty: 'easy' | 'medium' | 'hard';
}

function compareRecipeWithPantry(recipe: PantryRankRecipe, pantry: PantryEntryLike[]) {
  const ingredients = (recipe.ingredients || [])
    .map((i: string | IRecipeIngredient) =>
      typeof i === 'string'
        ? { name: i.trim() }
        : { name: (i.name || '').trim(), quantity: i.quantity, unit: i.unit }
    )
    .filter((i) => i.name.length > 0);

  if (ingredients.length === 0) {
    return {
      matchedIngredients: [] as string[],
      missingIngredients: [] as string[],
      coverage: 0,
      score: 0,
      reason: 'From the recipe library',
    };
  }

  // The one shared pantry formula (utils/pantryMatch, mirroring the
  // client card/detail/cookable calculation): quantity-aware partial
  // credit, exact canonical matching — no substring/token matching
  // (egg must not match eggplant here either).
  const match = pantryMatchFor({ ingredients }, pantry);
  const matchedIngredients = (match?.details ?? [])
    .filter((d) => d.status === 'full' || d.status === 'name-only')
    .map((d) => d.name);
  const missingIngredients = (match?.details ?? [])
    .filter((d) => d.status !== 'full' && d.status !== 'name-only')
    .map((d) => d.name);
  const percent = match?.percent ?? 0;
  const coverage = percent / 100;

  let reason = '';
  if (match?.cookable) {
    reason = `Pantry match ${percent}% — every ingredient is in your pantry.`;
  } else if (percent > 0) {
    const missingPreview = missingIngredients.slice(0, 2).join(', ');
    const moreCount = missingIngredients.length - 2;
    const moreSuffix = moreCount > 0 ? ` (+${moreCount} more)` : '';
    reason = `Pantry match ${percent}%. Still need: ${missingPreview}${moreSuffix}`;
  } else {
    reason = `None of its ${ingredients.length} ingredients are in your pantry yet`;
  }

  return {
    matchedIngredients,
    missingIngredients,
    coverage,
    // Score IS the pantry coverage for database suggestions, so the
    // percent shown here equals the card/detail percent.
    score: coverage,
    reason,
  };
}

function rankDbRecipes(
  recipes: PantryRankRecipe[],
  pantry: PantryEntryLike[],
  topK: number,
  prefs?: string[]
) {
  const prefSet = new Set((prefs ?? []).map((x) => x.toLowerCase().trim()).filter(Boolean));
  const scored = recipes.map((r) => {
    const comparison = compareRecipeWithPantry(r, pantry);
    // Relevance for database suggestions is preference-tag fit;
    // availability is pantry coverage. Separate numbers, never one
    // blended percent. No preferences -> relevance not computed.
    const tags = new Set((r.tags ?? []).map((t) => t.toLowerCase()));
    const relevance =
      prefSet.size === 0
        ? null
        : [...prefSet].filter((pref) => tags.has(pref)).length / prefSet.size;
    return {
      _id: String(r._id),
      recipe_id: r.slug || String(r._id),
      title: r.title,
      score: comparison.score,
      relevance_score: relevance,
      availability_score: comparison.coverage,
      coverage: comparison.coverage,
      matched_ingredients: comparison.matchedIngredients,
      missing_ingredients: comparison.missingIngredients,
      total_ingredients: (r.ingredients || []).length,
      reason: comparison.reason,
      imageUrl: r.imageUrl,
      prepTime: r.prepTime,
      cookTime: r.cookTime,
      servings: r.servings,
      cuisine: r.cuisine,
      difficulty: r.difficulty,
      inDatabase: true,
    };
  });

  scored.sort((a, b) => {
    if (b.coverage !== a.coverage) {
      return b.coverage - a.coverage;
    }
    return b.matched_ingredients.length - a.matched_ingredients.length;
  });

  // "From your pantry" must mean something: with a pantry to compare
  // against, a 0%-availability recipe is not a pantry suggestion.
  // (No pantry -> preference ranking may still surface recipes.)
  const eligible = pantry.length > 0 ? scored.filter((r) => r.coverage > 0) : scored;
  return eligible.slice(0, topK);
}

const similarSchema = z.object({
  top_k: z.number().int().min(1).max(20).default(5),
  strategy: z.enum(STRATEGIES).default('tfidf'),
  // Guests send their local allergies; signed-in callers may omit them
  // and their profile allergies are used.
  allergies: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  dietary_preferences: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
});

/**
 * Dietary preferences for a request: guests send their local list;
 * signed-in callers get their profile list merged in (payload can
 * only add). Hard diets in the list hard-exclude conflicting recipes.
 */
async function resolveDietaryPreferences(
  req: { user?: { sub: string } },
  explicit?: string[]
): Promise<string[]> {
  if (!req.user) return explicit ?? [];
  const user = await User.findById(req.user.sub).select('dietaryPreferences').lean();
  return mergeAllergies(user?.dietaryPreferences, explicit);
}

/**
 * Allergies for a request: guests use their explicit list; signed-in
 * users always get their profile allergies merged in (payload entries
 * can only add, never override — including an empty payload list).
 */
async function resolveAllergies(
  req: { user?: { sub: string } },
  explicit?: string[]
): Promise<string[]> {
  if (!req.user) return explicit ?? [];
  const user = await User.findById(req.user.sub).select('allergies').lean();
  return mergeAllergies(user?.allergies, explicit);
}

/**
 * Resolve recipe ids from the AI dataset back to their Mongo document.
 * Selects rich fields (images, times, servings) so client cards are fully functional.
 */
async function hydrateBySlug(recipeIds: string[]) {
  if (recipeIds.length === 0)
    return new Map<
      string,
      {
        _id: string;
        slug: string;
        imageUrl?: string;
        prepTime?: number;
        cookTime?: number;
        servings?: number;
        cuisine?: string;
        difficulty?: string;
        ingredientNames: string[];
      }
    >();

  const validObjectIds = recipeIds.filter((id) => /^[a-fA-F0-9]{24}$/.test(id));
  const docs = await Recipe.find({
    ...RECIPE_VISIBLE_FILTER,
    $or: [{ slug: { $in: recipeIds } }, { _id: { $in: validObjectIds } }],
  })
    .select('_id slug imageUrl prepTime cookTime servings cuisine difficulty ingredients')
    .lean();

  const map = new Map<
    string,
    {
      _id: string;
      slug: string;
      imageUrl?: string;
      prepTime?: number;
      cookTime?: number;
      servings?: number;
      cuisine?: string;
      difficulty?: string;
      ingredientNames: string[];
    }
  >();

  for (const d of docs) {
    const entry = {
      _id: String(d._id),
      slug: d.slug,
      imageUrl: d.imageUrl,
      prepTime: d.prepTime,
      cookTime: d.cookTime,
      servings: d.servings,
      cuisine: d.cuisine,
      difficulty: d.difficulty,
      ingredientNames: (d.ingredients ?? []).map((i) => (typeof i === 'string' ? i : i.name)),
    };
    if (d.slug) map.set(d.slug, entry);
    map.set(String(d._id), entry);
  }

  return map;
}

router.post(
  '/recipes/:slug/similar',
  optionalProtect,
  aiCostLimiter,
  validate({ body: similarSchema }),
  asyncHandler(async (req, res) => {
    const slug = req.params.slug;
    if (!slug) throw AppError.badRequest('Please choose a recipe first.');
    const {
      top_k,
      strategy,
      allergies: bodyAllergies,
      dietary_preferences: bodyPrefs,
    } = req.body as z.infer<typeof similarSchema>;
    const allergies = await resolveAllergies(req, bodyAllergies);
    const prefs = await resolveDietaryPreferences(req, bodyPrefs);

    try {
      // Over-fetch when screening so filtering conflicts can still fill top_k.
      const fetchK = allergies.length > 0 || prefs.length > 0 ? Math.min(top_k * 3, 20) : top_k;
      const result = await getSimilarRecipes(slug, fetchK, strategy as RecommendStrategy, {
        allergies,
        dietary_preferences: prefs,
      });
      const hydrated = await hydrateBySlug(result.results.map((r) => r.recipe_id));
      // Drop results that conflict with the caller's allergies: library
      // recipes by their stored ingredients, AI-dataset-only results by
      // title/matched ingredients (all the signal available for them).
      const screened = result.results.filter((r) => {
        const item = hydrated.get(r.recipe_id);
        const names = item ? item.ingredientNames : [r.title, ...(r.matched_ingredients ?? [])];
        return !findAllergyConflict(names, allergies) && !findDietaryConflict(names, prefs);
      });
      // Attach Mongo _id and rich metadata when the recipe exists in Mongo.
      const enriched = screened.slice(0, top_k).map((r) => {
        const item = hydrated.get(r.recipe_id);
        return {
          ...r,
          _id: item?._id,
          imageUrl: item?.imageUrl,
          prepTime: item?.prepTime,
          cookTime: item?.cookTime,
          servings: item?.servings,
          cuisine: item?.cuisine,
          difficulty: item?.difficulty,
        };
      });
      res.json({ ...result, count: enriched.length, results: enriched });
    } catch (err) {
      const status = (err as { response?: { status?: number } }).response?.status;
      // Not in the AI dataset (e.g. newer library recipes): no
      // similar recipes, not an error.
      if (status === 404) {
        res.json({ count: 0, results: [] });
        return;
      }
      throw new AppError(
        'That AI feature is unavailable right now. Please try again in a moment.',
        503
      );
    }
  })
);

// ---------------------------------------------------------------------------
// Semantic ("search by meaning") recipe search
// ---------------------------------------------------------------------------

const semanticSearchSchema = z.object({
  query: z.string().trim().min(1).max(200),
  top_k: z.number().int().min(1).max(50).default(24),
  // Guests send their local allergies; signed-in callers may omit them
  // and their profile allergies are used.
  allergies: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  dietary_preferences: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  // Soft preferences. Each screens results out unless its key is in
  // `relax`, in which case misses are offered as labelled
  // alternatives (exact matches first). `max_total_minutes` combines
  // with a time cap named in the query by taking the smaller.
  cuisine: z.string().trim().min(1).max(60).optional(),
  difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
  tag: z.string().trim().min(1).max(60).optional(),
  max_total_minutes: z.number().int().min(1).max(1440).optional(),
  // Which non-safety preferences may relax. Client contract values:
  // 'time', 'cuisine', 'main-ingredient' (sent both here and as
  // ?relax=time,cuisine / ?relax=none); 'difficulty'/'tag' also
  // accepted. Allergies and dietary rules are NEVER relaxable:
  // asking for them is reported in `ignoredRelax` and they stay
  // fully enforced, so this accepts free strings instead of
  // rejecting the whole search.
  relax: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
});

type SearchableRecipe = {
  _id: unknown;
  slug?: string;
  title: string;
  description?: string;
  cuisine?: string;
  difficulty?: string;
  tags?: string[];
  ingredients?: Array<string | { name: string }>;
  prepTime?: number;
  cookTime?: number;
  totalTime?: number;
  [key: string]: unknown;
};

function ingredientNames(recipe: SearchableRecipe): string[] {
  return (recipe.ingredients ?? []).map((i) => (typeof i === 'string' ? i : i.name));
}

// Read-only and LLM-free (TF-IDF + LSA in the AI service), so guests
// can use it and it does not spend the AI cost budget.
router.post(
  '/recipes/search',
  optionalProtect,
  validate({ body: semanticSearchSchema }),
  asyncHandler(async (req, res) => {
    const {
      query,
      top_k,
      allergies: bodyAllergies,
      dietary_preferences: bodyPrefs,
      cuisine,
      difficulty,
      tag,
      max_total_minutes,
      relax,
    } = req.body as z.infer<typeof semanticSearchSchema>;
    const allergies = await resolveAllergies(req, bodyAllergies);
    const savedPrefs = await resolveDietaryPreferences(req, bodyPrefs);
    const isAdmin = req.user?.role === 'admin';
    // Constraints named in the query are hard filters too:
    // "quick meatless dinner" excludes beef/chicken/fish and
    // anything over 30 minutes total, before any ranking, and an
    // ingredient named in the query ("chicken dinner in under 20
    // minutes") is mandatory — a quick salmon/tofu dinner is not a
    // match. The one exception is a non-safety preference the caller
    // explicitly put in `relax` (time/cuisine/main-ingredient/...):
    // those misses become labelled alternatives, exact matches
    // first. Allergies and dietary rules are never relaxable, even
    // when `relax` asks for them (see utils/searchAlternatives);
    // refused keys come back in `ignoredRelax` instead of failing
    // the search. The client sends relax both as ?relax=time,cuisine
    // (or ?relax=none) and in the body; when the query form is
    // present it wins, so ?relax=none cannot be overridden by a
    // stale body list.
    const intent = parseSearchIntent(query);
    const prefs = [...savedPrefs, ...intent.dietaryPreferences];
    const queryRelax = parseRelaxQuery(req.query.relax);
    const relaxRequested = queryRelax !== undefined || relax !== undefined;
    const { applied: appliedRelax, ignored: ignoredRelax } = normalizeRelaxRequest(
      queryRelax ?? relax
    );
    // The explicit cap is inclusive ("up to N"); a cap named in the
    // query keeps its own bound, so "under 20 minutes" stays
    // exclusive (exactly 20 minutes is a labelled alternative when
    // time may relax, never an exact match).
    const timeCap = combineTimeCaps(
      max_total_minutes != null ? { minutes: max_total_minutes, exclusive: false } : null,
      intent.maxTotalMinutes != null
        ? { minutes: intent.maxTotalMinutes, exclusive: intent.maxTotalMinutesExclusive }
        : null
    );
    const softConstraints = {
      maxTotalMinutes: timeCap?.minutes ?? null,
      maxTotalMinutesExclusive: timeCap?.exclusive ?? false,
      cuisine,
      difficulty,
      tag,
      requiredIngredients: intent.requiredIngredients,
    };
    const kept = keptLabels({
      allergies,
      dietaryPreferences: prefs,
      requiredIngredients: intent.requiredIngredients,
    });

    const visible = (await Recipe.find({
      ...RECIPE_VISIBLE_FILTER,
    }).lean()) as unknown as SearchableRecipe[];
    // Screened once, before either ranking path, so the keyword
    // fallback honours allergies, hard diets and query intent
    // exactly like the meaning search does. Title is a screening
    // name too ("Chicken ..." cannot slip past on generic
    // ingredients). Safety screening is unconditional; a soft
    // preference only screens when its key was not allowed to relax.
    const screened = visible.filter((r) => {
      const names = [r.title, ...ingredientNames(r)];
      return (
        !findAllergyConflict(names, allergies) &&
        !findDietaryConflict(names, prefs) &&
        // Named main ingredient screens here too, unless the caller
        // explicitly relaxed 'main-ingredient'.
        missesOnlyRelaxed(evaluateSoftConstraints(r, softConstraints), appliedRelax)
      );
    });
    const byKey = new Map<string, SearchableRecipe>();
    for (const recipe of screened) {
      if (recipe.slug) byKey.set(recipe.slug, recipe);
      byKey.set(String(recipe._id), recipe);
    }
    const toItem = (recipe: SearchableRecipe, score: number, reason: string) => {
      const evaluation = evaluateSoftConstraints(recipe, softConstraints);
      return {
        ...publicRecipe(recipe as Record<string, unknown>, isAdmin),
        searchScore: score,
        searchReason: reason,
        // Kept/relaxed labelling only when the caller asked about
        // relaxation, so the plain search payload is unchanged.
        ...(relaxRequested
          ? {
              relaxed: evaluation.relaxed,
              // "Has chicken" is only kept when this recipe has it.
              kept: evaluation.relaxed.some((entry) => entry.key === 'main-ingredient')
                ? kept.filter((label) => !label.startsWith('Has '))
                : kept,
              violation: evaluation.violation,
            }
          : {}),
        _violation: evaluation.violation,
      };
    };
    // Exact matches first, then the least-relaxed alternatives;
    // relevance breaks ties. Without relaxation every violation is
    // 0 and the ranking order is preserved.
    const finish = <T extends { _violation: number; searchScore: number }>(items: T[]) =>
      items
        .sort((a, b) => a._violation - b._violation || b.searchScore - a.searchScore)
        .slice(0, top_k)
        .map(({ _violation, ...item }) => item);
    const relaxReport = relaxRequested ? { appliedRelax, ignoredRelax } : {};
    // Over-fetch when alternatives are allowed, so exact matches
    // ranked below relaxed ones by relevance can still surface first.
    const fetchK = appliedRelax.length > 0 ? Math.min(top_k * 3, 50) : top_k;

    try {
      const result = await searchRecipesByMeaning({
        query,
        top_k: fetchK,
        allergies,
        dietary_preferences: prefs,
        recipes: screened.map((r) => ({
          id: r.slug || String(r._id),
          title: r.title,
          cuisine: r.cuisine ?? '',
          ingredients: ingredientNames(r),
          tags: r.tags ?? [],
          prep_time: r.prepTime,
          cook_time: r.cookTime,
        })),
      });
      const items = finish(
        result.results
          .map((hit) => {
            const recipe = byKey.get(hit.recipe_id);
            return recipe ? toItem(recipe, hit.score, hit.reason) : null;
          })
          .filter((item): item is NonNullable<typeof item> => item !== null)
      );
      res.json({
        success: true,
        mode: 'meaning',
        query,
        count: items.length,
        items,
        ...relaxReport,
      });
    } catch {
      const items = finish(
        keywordRank(screened, query, fetchK, {
          allergies,
          dietaryPreferences: prefs,
          maxTotalMinutes: softConstraints.maxTotalMinutes,
          maxTotalMinutesExclusive: softConstraints.maxTotalMinutesExclusive,
          relaxTime: appliedRelax.includes('time'),
          relaxMainIngredient: appliedRelax.includes('main-ingredient'),
        }).map(({ recipe, score }) => {
          const evaluation = evaluateSoftConstraints(recipe, softConstraints);
          const timeRelaxed = evaluation.relaxed.some((entry) => entry.key === 'time');
          const mainRelaxed = evaluation.relaxed.some((entry) => entry.key === 'main-ingredient');
          return toItem(
            recipe,
            score,
            [
              'Matches your words',
              ...(mainRelaxed ? [] : intent.requiredIngredients.map((group) => `has ${group[0]}`)),
              ...(softConstraints.maxTotalMinutes != null && !timeRelaxed
                ? [
                    softConstraints.maxTotalMinutesExclusive
                      ? `under your ${softConstraints.maxTotalMinutes}-minute limit`
                      : `fits your ${softConstraints.maxTotalMinutes}-minute limit`,
                  ]
                : []),
              ...evaluation.relaxed.map((entry) => entry.label),
            ].join('; ')
          );
        })
      );
      res.json({
        success: true,
        mode: 'keyword-fallback',
        query,
        count: items.length,
        items,
        ...relaxReport,
        note: 'Meaning search is unavailable right now, so these are keyword matches.',
      });
    }
  })
);
const planWeekSchema = z.object({
  ingredients: z.array(z.string().trim()).optional(),
  dietary_preferences: z.array(z.string().trim()).optional(),
  allergies: z.array(z.string().trim()).optional(),
  use_llm: z.boolean().default(false),
  /** When true, fall back to the user's pantry / prefs / allergies. */
  useProfile: z.boolean().default(true),
  objective: z.enum(OBJECTIVES).default('balanced'),
  weights: z.record(z.string(), z.number().min(0)).optional(),
  /** Snacks/drinks are opt-in; AI fill adds them only when true. */
  include_snacks: z.boolean().default(false),
  include_drinks: z.boolean().default(false),
  /** Any duration up to one week. */
  duration_days: z.number().int().min(1).max(7).default(7),
  start_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    // AI cannot generate for the past. One day of slack for
    // timezones ahead of/behind UTC.
    .refine(
      (d) => d >= new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
      'Start date cannot be in the past'
    )
    .optional(),
});

router.post(
  '/plan/week',
  protect,
  aiCostLimiter,
  validate({ body: planWeekSchema }),
  asyncHandler(async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const body = req.body as z.infer<typeof planWeekSchema>;

    let ings = body.ingredients ?? [];
    let prefs = body.dietary_preferences ?? [];
    // Profile allergies always apply, even with useProfile=false or an
    // empty payload list; the payload can only add to them.
    const user = await User.findById(req.user.sub);
    const allergies = mergeAllergies(user?.allergies, body.allergies);

    if (body.useProfile) {
      if (ings.length === 0) ings = freshPantryNames(user?.pantry);
      if (prefs.length === 0) prefs = user?.dietaryPreferences ?? [];
    }

    try {
      const plan = await generateWeekPlan({
        ingredients: ings,
        dietary_preferences: prefs,
        allergies,
        use_llm: body.use_llm,
        objective: body.objective as PlannerObjective,
        weights: body.weights,
        include_snacks: body.include_snacks,
        include_drinks: body.include_drinks,
        duration_days: body.duration_days,
        start_date: body.start_date,
      });
      // Cap at the requested duration whatever the AI returned.
      plan.days = plan.days.slice(0, body.duration_days);
      // Enforce opt-ins here too, whatever the AI service returned:
      // no snacks/drinks unless asked, no full meals as snacks, and
      // drinks land in dinner (there is no drinks box).
      const mealTags = (m: { tags?: string[] }) => (m.tags ?? []).map((t) => t.toLowerCase());
      const isDrinkMeal = (m: { slot: string; tags?: string[] }) =>
        ['drink', 'drinks'].includes(String(m.slot).toLowerCase()) || mealTags(m).includes('drink');
      const isSnackMeal = (m: { slot: string; tags?: string[] }) =>
        ['snack', 'snacks'].includes(String(m.slot).toLowerCase()) ||
        mealTags(m).some((t) => ['snack', 'snacks'].includes(t));
      const isHeavySnack = (m: { tags?: string[] }) => {
        const tags = mealTags(m);
        if (tags.some((t) => ['snack', 'snacks', 'drink', 'dessert'].includes(t))) return false;
        return tags.some((t) => ['main', 'main-course', 'meal', 'lunch', 'dinner'].includes(t));
      };
      plan.days = plan.days.map((d) => {
        const hasDrink = d.meals.some((m) => isDrinkMeal(m));
        const hasSnack = d.meals.some((m) => isSnackMeal(m) && !isHeavySnack(m));
        const meals = d.meals
          .filter(
            (m) =>
              (body.include_drinks || !isDrinkMeal(m)) &&
              (body.include_snacks || !isSnackMeal(m)) &&
              !(isSnackMeal(m) && isHeavySnack(m))
          )
          .map((m) =>
            isDrinkMeal(m)
              ? { ...m, slot: 'dinner' }
              : isSnackMeal(m)
                ? { ...m, slot: 'snacks' }
                : m
          );
        // The AI corpus may have no drink/snack recipes; when opted
        // in, add a placeholder so library substitution fills it
        // (drink from the library, light snack only).
        if (body.include_drinks && !hasDrink) {
          meals.push({ slot: 'dinner', recipe_id: '', title: 'Drink', tags: ['drink'] });
        }
        if (body.include_snacks && !hasSnack) {
          meals.push({ slot: 'snacks', recipe_id: '', title: 'Snack', tags: ['snack'] });
        }
        return { ...d, meals };
      });
      const allIds = plan.days.flatMap((d) => d.meals.map((m) => m.recipe_id));
      const hydrated = await hydrateBySlug(Array.from(new Set(allIds)));

      // The AI dataset is much larger than the Mongo library, so most
      // generated meals have no library document and the client cannot
      // assign them ("filled 0 meals"). Substitute those slots with
      // library recipes so a generated week actually fills: rotate
      // through the library (repeats across the week are expected with
      // ~10 recipes for 21 slots), never the same recipe in adjacent
      // slots when the pool allows, and never a recipe that conflicts
      // with the user's allergies or hard diets. Soft preferences
      // only order the pool (tagged matches first).
      const mealConflicts = (recipeId: string): boolean => {
        const item = hydrated.get(recipeId);
        if (!item) return false;
        return Boolean(
          findAllergyConflict(item.ingredientNames, allergies) ||
          findDietaryConflict(item.ingredientNames, prefs)
        );
      };
      const needsSubstitution = plan.days.some((d) =>
        d.meals.some((m) => !hydrated.get(m.recipe_id)?._id || mealConflicts(m.recipe_id))
      );
      let pool: Array<{
        _id: string;
        slug?: string;
        title: string;
        tags: string[];
        calories?: number;
      }> = [];
      if (needsSubstitution) {
        const library = await Recipe.find({ ...RECIPE_VISIBLE_FILTER })
          .select('_id slug title tags ingredients nutrition')
          .lean();
        const prefSet = new Set(prefs.map((p) => p.toLowerCase().trim()));
        pool = library
          .filter((r) => {
            const names = [r.title, ...(r.ingredients ?? []).map((i) => i.name)];
            return !findAllergyConflict(names, allergies) && !findDietaryConflict(names, prefs);
          })
          .map((r) => ({
            _id: String(r._id),
            slug: r.slug,
            title: r.title,
            tags: r.tags ?? [],
            calories: r.nutrition?.calories,
          }))
          .sort((a, b) => {
            const aPref = a.tags.some((t) => prefSet.has(t.toLowerCase())) ? 0 : 1;
            const bPref = b.tags.some((t) => prefSet.has(t.toLowerCase())) ? 0 : 1;
            return aPref - bPref || a.title.localeCompare(b.title);
          });
      }

      let rotation = 0;
      let lastRecipeId: string | undefined;
      const enrichedDays = plan.days.map((d) => {
        const meals = d.meals.map((m) => {
          const existingId = mealConflicts(m.recipe_id)
            ? undefined
            : hydrated.get(m.recipe_id)?._id;
          if (existingId) {
            lastRecipeId = existingId;
            return { ...m, _id: existingId };
          }
          // Substitution must respect the same rules: drink picks
          // only for drink meals, light picks only for snacks.
          const wantDrink = isDrinkMeal(m);
          const wantSnack = isSnackMeal(m);
          const eligible = pool.filter((r) => {
            const tags = r.tags.map((t) => t.toLowerCase());
            const drink = tags.includes('drink');
            const snack = tags.some((t) => ['snack', 'snacks'].includes(t));
            if (wantDrink) return drink;
            if (drink) return false;
            if (wantSnack) {
              if ((r.calories ?? 0) > 500) return false;
              if (snack || tags.includes('dessert')) return true;
              return !tags.some((t) =>
                ['main', 'main-course', 'meal', 'lunch', 'dinner'].includes(t)
              );
            }
            return !snack;
          });
          if (eligible.length === 0) return { ...m, _id: undefined };
          let pick = eligible[rotation % eligible.length]!;
          if (eligible.length > 1 && pick._id === lastRecipeId) {
            rotation += 1;
            pick = eligible[rotation % eligible.length]!;
          }
          rotation += 1;
          lastRecipeId = pick._id;
          // Drop the AI recipe's footprint numbers; they described a
          // different dish than the substituted library recipe.
          const { co2_kg, cost_usd, eco_score, ...rest } = m;
          void co2_kg;
          void cost_usd;
          void eco_score;
          return {
            ...rest,
            recipe_id: pick.slug || pick._id,
            title: pick.title,
            tags: pick.tags,
            _id: pick._id,
          };
        });
        // The AI returns a single meal per slot (plus optional
        // snacks; drinks already remapped to dinner); wrap them into
        // the slot-box arrays the
        // planner stores, keeping `meals` for existing clients.
        // Unknown slots stay only in `meals`; each box is capped.
        const boxes = Object.fromEntries(
          MEAL_PLAN_SLOTS.map((slot) => [slot, [] as typeof meals])
        ) as Record<MealPlanSlot, typeof meals>;
        for (const meal of meals) {
          const raw = String(meal.slot ?? '').toLowerCase();
          const slot = (
            raw === 'snack' ? 'snacks' : raw === 'drink' || raw === 'drinks' ? 'dinner' : raw
          ) as MealPlanSlot;
          if (slot in boxes && boxes[slot].length < MAX_RECIPES_PER_SLOT) {
            boxes[slot].push(meal);
          }
        }
        return { ...d, meals, ...boxes };
      });
      res.json({ ...plan, days: enrichedDays });
    } catch {
      throw new AppError(
        'That AI feature is unavailable right now. Please try again in a moment.',
        503
      );
    }
  })
);

// ---------------------------------------------------------------------------
// Cooking-assistant chat
// ---------------------------------------------------------------------------

/**
 * Library recipes the assistant actually named in its reply, so the
 * client can link to them instead of leaving plain text. Only exact
 * title mentions (case-insensitive, whole phrase) count — never a
 * guessed or partial match — and at most five, in mention order.
 */
export async function findRecipeReferences(
  reply: string
): Promise<Array<{ id: string; slug?: string; title: string }>> {
  if (!reply.trim()) return [];
  const recipes = await Recipe.find({ ...RECIPE_VISIBLE_FILTER })
    .select('_id slug title')
    .lean();
  const haystack = ` ${reply.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
  const found: Array<{ id: string; slug?: string; title: string; at: number }> = [];
  for (const r of recipes) {
    const title = (r.title ?? '').trim();
    if (title.length < 4) continue;
    const needle = ` ${title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()} `;
    const at = haystack.indexOf(needle);
    if (at >= 0) found.push({ id: String(r._id), slug: r.slug, title, at });
  }
  return found
    .sort((a, b) => a.at - b.at)
    .slice(0, 5)
    .map(({ id, slug, title }) => ({ id, slug, title }));
}

const chatSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().trim().min(1).max(4000),
      })
    )
    .min(1)
    .max(20),
  recipe_context: z.string().max(4000).optional(),
  /** When true, fold the user's pantry / prefs / allergies into the system prompt. */
  useProfile: z.boolean().default(true),
  /** Client IANA timezone, so chat date resolution uses the user's day. */
  timezone: z.string().trim().min(1).max(64).optional(),
  /** Client's local Monday (`YYYY-MM-DD`); wins for week identity. */
  weekStartDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});

router.post(
  '/chat',
  protect,
  aiCostLimiter,
  validate({ body: chatSchema }),
  asyncHandler(async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const body = req.body as z.infer<typeof chatSchema>;
    let pantry: string[] = [];
    let prefs: string[] = [];
    // Profile allergies always apply (useProfile only gates pantry/prefs).
    const user = await User.findById(req.user.sub);
    const allergies = user?.allergies ?? [];
    if (body.useProfile) {
      pantry = freshPantryNames(user?.pantry);
      prefs = user?.dietaryPreferences ?? [];
    }
    try {
      const result = await getAssistantReply({
        messages: body.messages,
        pantry,
        dietary_preferences: prefs,
        allergies,
        recipe_context: body.recipe_context,
      });
      // Apply any structured actions the assistant returned (e.g. add a
      // recipe to the user's weekly plan) and surface the resolved details
      // (calories, ingredients) so the client can render confirmation cards.
      // We pass the user's last message so chatActions can fall back to
      // parsing an explicit date (e.g. "june 4") if the LLM didn't fill
      // target_date — this prevents the recipe from landing on the wrong
      // week's Thursday when the LLM gets calendar math wrong.
      const lastUserMessage =
        [...body.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
      const appliedActions = await applyChatActions(
        req.user.sub,
        {
          dietaryPreferences: prefs,
          allergies,
          timezone: body.timezone,
          weekStartDate: body.weekStartDate,
        },
        result.actions,
        lastUserMessage
      );
      const recipe_references = await findRecipeReferences(result.reply ?? '');
      res.json({ ...result, applied_actions: appliedActions, recipe_references });
    } catch {
      throw new AppError(
        'That AI feature is unavailable right now. Please try again in a moment.',
        503
      );
    }
  })
);

router.post(
  '/chat/stream',
  protect,
  aiCostLimiter,
  validate({ body: chatSchema }),
  asyncHandler(async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const userId = req.user.sub;
    const body = req.body as z.infer<typeof chatSchema>;
    let pantry: string[] = [];
    let prefs: string[] = [];
    // Profile allergies always apply (useProfile only gates pantry/prefs).
    const user = await User.findById(userId);
    const allergies = user?.allergies ?? [];
    if (body.useProfile) {
      pantry = freshPantryNames(user?.pantry);
      prefs = user?.dietaryPreferences ?? [];
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const lastUserMessage =
      [...body.messages].reverse().find((m) => m.role === 'user')?.content ?? '';

    try {
      const stream = await getAssistantStream({
        messages: body.messages,
        pantry,
        dietary_preferences: prefs,
        allergies,
        recipe_context: body.recipe_context,
      });

      let buffer = '';
      let doneSeen = false;
      stream.on('data', async (chunk: Buffer) => {
        if (doneSeen || res.writableEnded) return;
        const text = chunk.toString();
        buffer += text;
        const lines = buffer.split('\n\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          let parsed: { type?: string; actions?: unknown; reply?: string };
          try {
            parsed = JSON.parse(line.slice(6));
          } catch {
            res.write(`${line}\n\n`);
            continue;
          }
          if (parsed.type === 'done') {
            doneSeen = true;
            try {
              const appliedActions = await applyChatActions(
                userId,
                {
                  dietaryPreferences: prefs,
                  allergies,
                  timezone: body.timezone,
                  weekStartDate: body.weekStartDate,
                },
                parsed.actions as Parameters<typeof applyChatActions>[2],
                lastUserMessage
              );
              const recipe_references = await findRecipeReferences(parsed.reply ?? '');
              if (!res.writableEnded) {
                res.write(
                  `data: ${JSON.stringify({ ...parsed, applied_actions: appliedActions, recipe_references })}\n\n`
                );
              }
            } catch (err) {
              // Actions failed to apply: still terminate the stream
              // with the done payload (no applied_actions) rather
              // than hanging or forwarding a raw duplicate.
              logger.error({ err }, 'Streaming chat action application failed');
              if (!res.writableEnded) {
                res.write(`data: ${JSON.stringify({ ...parsed, applied_actions: [] })}\n\n`);
              }
            }
            if (!res.writableEnded) res.end();
            return;
          }
          res.write(`${line}\n\n`);
        }
      });

      stream.on('end', () => {
        if (res.writableEnded) return;
        if (!doneSeen) {
          // Upstream ended mid-reply (partial failure): tell the
          // client instead of silently closing after partial tokens.
          logger.error('Streaming chat ended without a done event');
          res.write(
            `data: ${JSON.stringify({ type: 'error', message: 'The assistant stopped before finishing. Please try again.' })}\n\n`
          );
        }
        res.end();
      });

      stream.on('error', (err) => {
        logger.error({ err }, 'Streaming chat error');
        if (!res.writableEnded) {
          res.write(
            `data: ${JSON.stringify({ type: 'error', message: 'The assistant stopped before finishing. Please try again.' })}\n\n`
          );
          res.end();
        }
      });
    } catch {
      res.write(
        `data: ${JSON.stringify({ type: 'error', message: 'The assistant is unavailable right now. Please try again in a moment.' })}\n\n`
      );
      res.end();
    }
  })
);

// ---------------------------------------------------------------------------
// Smart pantry parser
// ---------------------------------------------------------------------------

const parsePantrySchema = z.object({
  text: z.string().trim().min(1).max(2000),
});

router.post(
  '/pantry/parse',
  protect,
  aiCostLimiter,
  validate({ body: parsePantrySchema }),
  asyncHandler(async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const { text } = req.body as z.infer<typeof parsePantrySchema>;
    try {
      const result = await parsePantryText(text);
      res.json(result);
    } catch {
      throw new AppError(
        'That AI feature is unavailable right now. Please try again in a moment.',
        503
      );
    }
  })
);

// ---------------------------------------------------------------------------
// Capabilities — surfaces whether LLM features are wired up
// ---------------------------------------------------------------------------

router.get(
  '/capabilities',
  optionalProtect,
  asyncHandler(async (_req, res) => {
    const caps = await getCapabilities();
    res.json(caps);
  })
);

// ---------------------------------------------------------------------------
// Vision-based pantry capture (advanced feature)
// ---------------------------------------------------------------------------

const visionSchema = z.object({
  image_base64: z
    .string()
    .min(40)
    .max(10 * 1024 * 1024), // up to ~7 MB decoded
  hint: z.string().max(500).optional(),
});

router.post(
  '/pantry/vision',
  protect,
  aiCostLimiter,
  validate({ body: visionSchema }),
  asyncHandler(async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const { image_base64, hint } = req.body as z.infer<typeof visionSchema>;
    try {
      const result = await parsePantryImage({ image_base64, hint });
      res.json(result);
    } catch {
      throw new AppError(
        'That AI feature is unavailable right now. Please try again in a moment.',
        503
      );
    }
  })
);

// ---------------------------------------------------------------------------
// Sustainability footprint
// ---------------------------------------------------------------------------

router.get(
  '/recipes/:slug/footprint',
  optionalProtect,
  aiCostLimiter,
  asyncHandler(async (req, res) => {
    const slug = req.params.slug;
    if (!slug) throw AppError.badRequest('Please choose a recipe first.');
    try {
      const result = await getRecipeFootprint(slug);
      res.json(result);
    } catch (err) {
      const status = (err as { response?: { status?: number } }).response?.status;
      if (status === 404) throw AppError.notFound('We could not find that recipe.');
      throw new AppError(
        'That AI feature is unavailable right now. Please try again in a moment.',
        503
      );
    }
  })
);

const footprintBatchSchema = z.object({
  recipes: z
    .array(
      z.object({
        recipe_id: z.string().trim().min(1).max(200),
        title: z.string().trim().max(300).default(''),
        // Bare names (legacy callers, scored with the labelled 100 g
        // fallback) or the recipe's own quantity/unit per ingredient.
        ingredients: z
          .array(
            z.union([
              z.string().trim().min(1).max(200),
              z.object({
                name: z.string().trim().min(1).max(200),
                quantity: z.number().positive().max(100_000).optional(),
                unit: z.string().trim().max(50).optional(),
              }),
            ])
          )
          .min(1)
          .max(100),
        // Servings the recipe makes / servings being cooked; the AI
        // service scales amounts by portions/servings, like groceries.
        servings: z.number().positive().max(100).optional(),
        portions: z.number().positive().max(100).optional(),
      })
    )
    .min(1)
    .max(21),
});

// Footprints for the meals in a saved plan, scored from their ingredients
// (library recipes mostly aren't in the AI dataset). Cheap local math in
// the AI service, so no aiCostLimiter — the global limiter still applies,
// and guests get it too (their plan is local, ingredients come with it).
router.post(
  '/recipes/footprint/batch',
  optionalProtect,
  validate({ body: footprintBatchSchema }),
  asyncHandler(async (req, res) => {
    try {
      const result = await computeRecipeFootprints(req.body.recipes);
      res.json(result);
    } catch {
      throw new AppError(
        'That AI feature is unavailable right now. Please try again in a moment.',
        503
      );
    }
  })
);

// ---------------------------------------------------------------------------
// Interaction recording (powers the collaborative model)
// ---------------------------------------------------------------------------

const interactionsSchema = z.object({
  recipe_ids: z.array(z.string().trim().min(1)).min(2).max(50),
});

router.post(
  '/interactions/record',
  protect,
  validate({ body: interactionsSchema }),
  asyncHandler(async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const { recipe_ids } = req.body as z.infer<typeof interactionsSchema>;
    try {
      const result = await recordInteractions(recipe_ids);
      res.json(result);
    } catch {
      throw new AppError(
        'That AI feature is unavailable right now. Please try again in a moment.',
        503
      );
    }
  })
);

// ---------------------------------------------------------------------------
// RAG recipe suggester
// ---------------------------------------------------------------------------

const ragSuggestSchema = z.object({
  pantry: z.array(z.string().trim()).optional(),
  dietary_preferences: z.array(z.string().trim()).optional(),
  allergies: z.array(z.string().trim()).optional(),
  top_k: z.number().int().min(1).max(20).default(5),
  useProfile: z.boolean().default(true),
});

router.post(
  '/rag/suggest',
  protect,
  aiCostLimiter,
  validate({ body: ragSuggestSchema }),
  asyncHandler(async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const body = req.body as z.infer<typeof ragSuggestSchema>;

    let pantry = body.pantry ?? [];
    let prefs = body.dietary_preferences ?? [];
    // Profile allergies always merge in; payload can only add.
    const user = await User.findById(req.user.sub);
    const allergies = mergeAllergies(user?.allergies, body.allergies);

    if (body.useProfile) {
      if (pantry.length === 0) pantry = freshPantryNames(user?.pantry);
      if (prefs.length === 0) prefs = user?.dietaryPreferences ?? [];
    }

    if (pantry.length === 0) {
      throw AppError.badRequest('Add some pantry items first, then ask for suggestions.');
    }

    try {
      const result = await ragSuggest({
        pantry,
        dietary_preferences: prefs,
        allergies,
        top_k: body.top_k,
      });
      res.json(result);
    } catch {
      throw new AppError(
        'That AI feature is unavailable right now. Please try again in a moment.',
        503
      );
    }
  })
);

const ragQuerySchema = z.object({
  question: z.string().trim().min(1).max(500),
  top_k: z.number().int().min(1).max(10).default(5),
  allergies: z.array(z.string().trim()).optional(),
});

router.post(
  '/rag/query',
  protect,
  aiCostLimiter,
  validate({ body: ragQuerySchema }),
  asyncHandler(async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const {
      question,
      top_k,
      allergies: bodyAllergies,
    } = req.body as z.infer<typeof ragQuerySchema>;
    // Send the profile allergies so RAG Q&A hard-filters allergen
    // recipes (it previously received none and could suggest them).
    const allergies = await resolveAllergies(req, bodyAllergies);
    try {
      const result = await ragQuery({ question, top_k, allergies });
      res.json(result);
    } catch {
      throw new AppError(
        'That AI feature is unavailable right now. Please try again in a moment.',
        503
      );
    }
  })
);

// ---------------------------------------------------------------------------
// Culinary Knowledge Graph
// ---------------------------------------------------------------------------

const substitutesSchema = z.object({
  ingredient: z.string().trim().min(1).max(100),
  context: z.string().trim().optional(),
  // Comma-separated guest allergies; signed-in callers may omit it and
  // their profile allergies are used.
  allergies: z.string().trim().max(500).optional(),
  // Comma-separated guest dietary preferences; signed-in callers may
  // omit it and their profile preferences are used. Hard diets
  // (vegan/vegetarian/gluten-free/...) filter substitutes too.
  dietary_preferences: z.string().trim().max(500).optional(),
});

router.get(
  '/knowledge/substitutes',
  optionalProtect,
  validate({ query: substitutesSchema }),
  asyncHandler(async (req, res) => {
    const {
      ingredient,
      context,
      allergies: allergiesParam,
      dietary_preferences: prefsParam,
    } = req.query as unknown as z.infer<typeof substitutesSchema>;
    const splitParam = (value: string | undefined) =>
      value === undefined
        ? undefined
        : value
            .split(',')
            .map((a) => a.trim())
            .filter(Boolean);
    const allergies = await resolveAllergies(req, splitParam(allergiesParam));
    const prefs = await resolveDietaryPreferences(req, splitParam(prefsParam));
    try {
      // Pass the caller's constraints to the AI service so it screens
      // there too, then screen again here: never suggest a substitute
      // that violates an allergy (almond milk for tree-nuts, pecorino
      // for dairy) or breaks a hard diet (Greek yogurt for a vegan,
      // worcestershire sauce for a vegetarian) — including through an
      // instruction in its notes ("requires extra egg").
      const result = await getKnowledgeSubstitutes(ingredient, context, {
        allergies,
        dietaryPreferences: prefs,
      });
      const substitutions = (result.substitutions ?? []).filter((s) =>
        isSubstitutionSafe(s, allergies, prefs)
      );
      res.json({ ...result, substitutions });
    } catch {
      throw new AppError(
        'That AI feature is unavailable right now. Please try again in a moment.',
        503
      );
    }
  })
);

const pairingsSchema = z.object({
  ingredient: z.string().trim().min(1).max(100),
});

router.get(
  '/knowledge/pairings',
  optionalProtect,
  validate({ query: pairingsSchema }),
  asyncHandler(async (req, res) => {
    const { ingredient } = req.query as unknown as z.infer<typeof pairingsSchema>;
    try {
      const result = await getKnowledgePairings(ingredient);
      res.json(result);
    } catch {
      throw new AppError(
        'That AI feature is unavailable right now. Please try again in a moment.',
        503
      );
    }
  })
);

// ---------------------------------------------------------------------------
// Autonomous Agentic Chat
// ---------------------------------------------------------------------------

const agentChatSchema = z.object({
  message: z.string().trim().min(1).max(2000),
  history: z
    .array(
      z.object({
        role: z.string(),
        content: z.string(),
      })
    )
    .optional(),
  pantry: z.array(z.string().trim()).optional(),
  allergies: z.array(z.string().trim()).optional(),
  dietary_preferences: z.array(z.string().trim()).optional(),
});

router.post(
  '/agent/chat',
  protect,
  aiCostLimiter,
  validate({ body: agentChatSchema }),
  asyncHandler(async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const body = req.body as z.infer<typeof agentChatSchema>;
    // Server profile is authoritative for allergies: client-supplied
    // allergies can only add to the profile list, never replace it
    // (an empty list previously screened nothing).
    const allergies = await resolveAllergies(req, body.allergies);
    // Same for hard dietary rules: the agent's substitution tool must
    // screen against the profile's rules, not only what the client sent.
    const dietary_preferences = await resolveDietaryPreferences(req, body.dietary_preferences);
    try {
      const result = await agentChat({ ...body, allergies, dietary_preferences });
      res.json(result);
    } catch {
      throw new AppError(
        'That AI feature is unavailable right now. Please try again in a moment.',
        503
      );
    }
  })
);

// ---------------------------------------------------------------------------
// A/B Experimentation
// ---------------------------------------------------------------------------

// Admin only: experiment definitions are operational data and no
// client screen reads them.
router.get(
  '/experiments',
  protect,
  requireRole('admin'),
  asyncHandler(async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    try {
      const result = await listExperiments();
      res.json(result);
    } catch {
      throw new AppError(
        'That AI feature is unavailable right now. Please try again in a moment.',
        503
      );
    }
  })
);

export default router;
