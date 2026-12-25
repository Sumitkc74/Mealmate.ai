import { syncRecipesToRag } from '../services/ragSync';
import type { FilterQuery, SortOrder } from 'mongoose';
import { Types } from 'mongoose';
import { Recipe, slugifyRecipeTitle, RECIPE_VISIBLE_FILTER, type IRecipe } from '../models/Recipe';
import { RecipeSuggestion } from '../models/RecipeSuggestion';
import {
  findDuplicateRecipe,
  findSimilarRecipes,
  isDuplicateKeyError,
  type ExistingRecipeRef,
} from '../services/recipeDuplicates';
import {
  deletionClaimableFilter,
  hardDeleteRecipe,
  notifyRecipeLifecycle,
  RECIPE_DELETION_GRACE_DAYS,
} from '../services/recipeLifecycle';
import { randomUUID } from 'node:crypto';
import { AppError } from '../utils/AppError';
import { asyncHandler } from '../utils/asyncHandler';
import { User } from '../models/User';
import { generateRecipeWithRetry, saveGeneratedRecipe } from '../services/chatActions';
import {
  verifyRecipe,
  assertRecipeSafe,
  estimateNutrition,
  applyVerificationTag,
  toStoredVerification,
} from '../services/recipeVerifier';
import {
  recordReverifyRun,
  claimReverifyRun,
  releaseReverifyRun,
} from '../services/reverifyStatus';
import { deriveImageSource, normalizeImageCredit } from '../utils/imageSource';
import {
  findAllergyConflict,
  generatedRecipeScreenTexts,
  mergeAllergies,
} from '../utils/allergens';
import { findDietaryConflict } from '../utils/dietary';
import { findCachedImagePath, isAllowedImageUrl } from '../services/imageCache';
import type { VerifyRecipeResponse } from '../services/aiClient';
import type {
  CreateRecipeInput,
  UpdateRecipeInput,
  ListRecipesQuery,
  GenerateRecipeInput,
  BulkCreateRecipeInput,
  VerifyRecipeInput,
  EstimateNutritionSchemaInput,
} from '../validators/recipeSchemas';

/**
 * Public view of a recipe. `createdBy` (the author's account id) and
 * `verification` (the gatekeeper's score/issues) are internal: the
 * public list/detail endpoints must not leak them to guests or other
 * users. Admins keep the full document (review queue work). The
 * creator's own create response is not a public view and is unchanged.
 */
export function publicRecipe<T extends Record<string, unknown>>(recipe: T, isAdmin: boolean): T {
  if (isAdmin) return recipe;
  const rest: Record<string, unknown> = { ...recipe };
  delete rest.createdBy;
  delete rest.verification;
  return rest as T;
}

function recipeToPlain(recipe: unknown): Record<string, unknown> {
  // toJSON, not toObject: the schema's toJSON transform (id/version,
  // no _id/__v) is the wire shape res.json applied before stripping.
  const doc = recipe as { toJSON?: () => Record<string, unknown> };
  return typeof doc.toJSON === 'function' ? doc.toJSON() : (recipe as Record<string, unknown>);
}

export const listRecipes = asyncHandler(async (req, res) => {
  const { q, cuisine, tag, maxPrepTime, difficulty, page, limit, offset, sort, favoritesOnly } =
    req.query as unknown as ListRecipesQuery;

  const filter: FilterQuery<IRecipe> = {};
  // Archived / deletion-scheduled recipes leave the library for
  // everyone except admin. Favorites keep them (refs still work,
  // client shows the notice).
  if (!favoritesOnly && req.user?.role !== 'admin') {
    Object.assign(filter, RECIPE_VISIBLE_FILTER);
  }
  if (cuisine) filter.cuisine = cuisine;
  if (tag) filter.tags = tag;
  if (typeof maxPrepTime === 'number') filter.prepTime = { $lte: maxPrepTime };
  if (difficulty) filter.difficulty = difficulty;

  if (favoritesOnly) {
    // Filter before pagination so favorites on later pages are
    // reachable. Signed-out callers have no server favorites: empty
    // page, total 0 (guests filter their local list client-side).
    const user = req.user
      ? await User.findById(req.user.sub).select('favoriteRecipes').lean()
      : null;
    filter._id = { $in: user?.favoriteRecipes ?? [] };
  }

  let sortSpec: Record<string, SortOrder> | { score: { $meta: 'textScore' } } = { createdAt: -1 };
  let projection: Record<string, unknown> | undefined;

  if (q) {
    filter.$text = { $search: q };
    // Default to relevance ranking whenever the user supplied a query
    if (sort === 'relevance' || sort === 'recent') {
      projection = { score: { $meta: 'textScore' } };
      sortSpec = { score: { $meta: 'textScore' } };
    }
  }

  if (sort === 'fastest') sortSpec = { prepTime: 1, cookTime: 1 };

  const skip = offset ?? (page - 1) * limit;
  const [items, total] = await Promise.all([
    Recipe.find(filter, projection)
      .sort(sortSpec as never)
      .skip(skip)
      .limit(limit)
      .lean(),
    Recipe.countDocuments(filter),
  ]);

  res.json({
    success: true,
    page,
    limit,
    offset: skip,
    total,
    pages: Math.ceil(total / limit) || 1,
    items: items.map((item) =>
      publicRecipe(item as unknown as Record<string, unknown>, req.user?.role === 'admin')
    ),
  });
});

export const getRecipe = asyncHandler<{ id: string }>(async (req, res) => {
  // Id or slug: a 24-hex id looks up by _id, anything else is treated
  // as a slug. An unknown/invalid slug is a 404, never a 400/500 —
  // old-style slug URLs (/recipes/pho-mqa0sdys) are "not found" (or
  // the recipe, when the slug still exists), not a bad request.
  const param = (req.params.id ?? '').trim();
  const recipe = /^[a-fA-F0-9]{24}$/.test(param)
    ? await Recipe.findById(param)
    : param
      ? await Recipe.findOne({ slug: param.toLowerCase() })
      : null;
  if (!recipe) throw AppError.notFound('Recipe not found');
  res.json({
    success: true,
    recipe: publicRecipe(recipeToPlain(recipe), req.user?.role === 'admin'),
  });
});

/**
 * Public recipe-image endpoint: `GET /api/recipes/image?src=<remote URL>`.
 *
 * The server disk is only an image cache, never persistent storage, so a
 * stored imageUrl is always the remote URL. This endpoint is the speed
 * layer: if the remote image is cached on disk, serve the fast local
 * copy; if the cache is gone (a deploy wipes the disk), 302-redirect to
 * the remote original instead of failing. The redirect carries
 * `no-store` so a later cache hit is never shadowed by a cached
 * redirect. Cached files are content-addressed by URL hash, so they are
 * immutable and safe to cache long-term.
 *
 * `src` must be an http(s) URL on an allow-listed image host
 * (Pollinations / Wikimedia) — anything else is a 400, so the endpoint
 * cannot be used as an open redirect or SSRF proxy.
 */
export const getRecipeImage = asyncHandler(async (req, res) => {
  const src = (req.query as { src?: unknown }).src;
  if (typeof src !== 'string' || !src.trim()) {
    throw AppError.badRequest('That image could not be loaded.');
  }
  if (!isAllowedImageUrl(src)) {
    throw AppError.badRequest('That image could not be loaded.');
  }
  const cached = await findCachedImagePath(src);
  if (cached) {
    res.sendFile(cached, { maxAge: '30d', immutable: true });
    return;
  }
  res.set('Cache-Control', 'no-store');
  res.redirect(302, src);
});

async function holdAsDuplicateSuggestion(
  body: CreateRecipeInput,
  duplicate: ExistingRecipeRef,
  userId: string
): Promise<string> {
  const target = await Recipe.findById(duplicate._id).select('updatedAt __v').lean();
  const suggestion = await RecipeSuggestion.create({
    title: body.title,
    description: body.description,
    ingredients: body.ingredients,
    instructions: body.instructions,
    cuisine: body.cuisine,
    tags: body.tags ?? [],
    prepTime: body.prepTime,
    cookTime: body.cookTime,
    servings: body.servings,
    nutrition: body.nutrition,
    imageUrl: body.imageUrl,
    imageSource: deriveImageSource(body.imageUrl),
    imageCredit: normalizeImageCredit(body.imageCredit),
    difficulty: body.difficulty ?? 'medium',
    targetRecipeId: duplicate._id,
    baseRecipeUpdatedAt: target?.updatedAt,
    baseRecipeVersion: target?.__v,
    suggestedBy: userId,
    status: 'pending',
  });
  return String(suggestion._id);
}

export const createRecipe = asyncHandler<unknown, unknown, CreateRecipeInput>(async (req, res) => {
  if (!req.user) throw AppError.unauthorized();

  // Duplicate check runs BEFORE verification: a duplicate must not burn
  // an AI verification call, and it never becomes a second public
  // recipe — the submission is held as a suggestion for the admin.
  const duplicate = await findDuplicateRecipe(req.body.title);
  if (duplicate) {
    const suggestionId = await holdAsDuplicateSuggestion(req.body, duplicate, req.user.sub);
    res.status(200).json({
      success: true,
      duplicate: true,
      suggestionId,
      existingRecipe: duplicate,
    });
    return;
  }

  const warnings = await findSimilarRecipes(req.body.title);
  const verification = await assertRecipeSafe(req.body);
  try {
    const recipe = await Recipe.create({
      ...req.body,
      imageSource: deriveImageSource(req.body.imageUrl),
      imageCredit: normalizeImageCredit(req.body.imageCredit),
      tags: applyVerificationTag(req.body.tags, verification.verdict),
      source: 'user',
      aiReviewPending: verification.aiUnavailable === true,
      verification: toStoredVerification(verification),
      createdBy: req.user.sub,
    });
    res.status(201).json({ success: true, recipe, warnings });
    void syncRecipesToRag();
  } catch (err) {
    // Concurrent create won the normalizedTitle/slug unique index:
    // merge gracefully into the same duplicate-suggestion path.
    if (!isDuplicateKeyError(err)) throw err;
    const winner = await findDuplicateRecipe(req.body.title);
    if (!winner) throw AppError.conflict('A recipe with this title already exists.');
    const suggestionId = await holdAsDuplicateSuggestion(req.body, winner, req.user.sub);
    res.status(200).json({
      success: true,
      duplicate: true,
      suggestionId,
      existingRecipe: winner,
    });
  }
});

export const bulkCreateRecipes = asyncHandler<unknown, unknown, BulkCreateRecipeInput>(
  async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const { recipes } = req.body;
    if (!Array.isArray(recipes) || recipes.length === 0) {
      throw AppError.badRequest('Add at least one recipe to import.');
    }

    // Duplicates are skipped per item and reported — a duplicate must
    // never abort the batch and lose the other items. Bulk imports do
    // NOT create suggestions; that path is for single manual creates.
    // The duplicate check runs before verification so a skipped item
    // does not burn an AI verification call. Verification still runs
    // for every kept item before any create, so a failing check aborts
    // the import before anything is written (as before).
    const skipped: Array<{
      title: string;
      reason: string;
      existingRecipe: ExistingRecipeRef | null;
    }> = [];
    const seenSlugs = new Map<string, string>();
    const kept: Array<{
      recipe: BulkCreateRecipeInput['recipes'][number];
      verification: VerifyRecipeResponse;
    }> = [];
    for (const r of recipes) {
      const bare = slugifyRecipeTitle(r.title);
      const duplicate = await findDuplicateRecipe(r.title);
      if (duplicate) {
        skipped.push({
          title: r.title,
          reason: 'A recipe with this title already exists.',
          existingRecipe: duplicate,
        });
        continue;
      }
      const earlierTitle = bare ? seenSlugs.get(bare) : undefined;
      if (earlierTitle) {
        skipped.push({
          title: r.title,
          reason: `Duplicate of "${earlierTitle}" in this import.`,
          existingRecipe: null,
        });
        continue;
      }
      if (bare) seenSlugs.set(bare, r.title);
      kept.push({ recipe: r, verification: await assertRecipeSafe(r) });
    }

    // Per-item results, never silent partial commit: a concurrent
    // duplicate (unique index) is skipped+reported, any other create
    // failure is reported in `failed`, and the rest still land.
    const createdRecipes = [];
    const failed: Array<{ title: string; reason: string }> = [];
    for (const { recipe: r, verification } of kept) {
      try {
        const doc = await Recipe.create({
          ...r,
          imageSource: deriveImageSource(r.imageUrl),
          imageCredit: normalizeImageCredit(r.imageCredit),
          tags: applyVerificationTag(r.tags, verification?.verdict),
          source: 'user',
          aiReviewPending: verification?.aiUnavailable === true,
          verification: verification ? toStoredVerification(verification) : undefined,
          createdBy: req.user.sub,
        });
        createdRecipes.push(doc);
      } catch (err) {
        if (isDuplicateKeyError(err)) {
          skipped.push({
            title: r.title,
            reason: 'A recipe with this title already exists.',
            existingRecipe: await findDuplicateRecipe(r.title),
          });
        } else {
          failed.push({
            title: r.title,
            reason: err instanceof Error ? err.message : 'Create failed.',
          });
        }
      }
    }

    res.status(201).json({
      success: true,
      count: createdRecipes.length,
      recipes: createdRecipes,
      skipped,
      failed,
    });
    if (createdRecipes.length > 0) void syncRecipesToRag();
  }
);

/**
 * AI-driven recipe generation endpoint.
 *
 * Used by the planner's recipe picker (and any future "create with AI"
 * UI). The flow is:
 *   1. Call the Python AI service via `generateRecipeWithRetry` (which
 *      transparently retries once with a simplified query if the model
 *      chokes on a compound request like "X and Y").
 *   2. Persist the recipe via the same `saveGeneratedRecipe` helper used
 *      by the chat-driven add-to-plan flow, so the result is a real
 *      MongoDB document with `source: 'ai-generated'`.
 *   3. Honour the user's stored dietary preferences unless the caller
 *      overrides them / opts out of profile preferences. Profile
 *      allergies always apply (union with any payload allergies, like
 *      the aiRoutes endpoints): an empty payload list or
 *      useProfilePreferences=false can never remove them.
 */
export const generateRecipe = asyncHandler<unknown, unknown, GenerateRecipeInput>(
  async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const { query, dietaryPreferences, allergies, useProfilePreferences } = req.body;

    // Dietary prefs: pull stored prefs if the client didn't supply
    // them — unless the caller explicitly opted out of profile
    // preferences (unchecking "Include my profile preferences"), in
    // which case a missing field means none, not "load the profile".
    // Allergies are different: profile allergies always merge in
    // (union, payload can only add), even with an empty payload list
    // or useProfilePreferences=false — like aiRoutes.
    const user = await User.findById(req.user.sub).select('dietaryPreferences allergies').lean();
    const dietary =
      useProfilePreferences === false
        ? (dietaryPreferences ?? [])
        : (dietaryPreferences ?? user?.dietaryPreferences ?? []);
    const allergyList = mergeAllergies(user?.allergies, allergies);

    const { result, usedQuery } = await generateRecipeWithRetry(query, {
      dietary_preferences: dietary,
      allergies: allergyList,
    });

    if (!result.success || !result.recipe) {
      throw AppError.badGateway(
        result.message ||
          "The AI couldn't generate that recipe right now. Try a more specific name."
      );
    }

    // Defence in depth: the AI service screens its own output, but
    // re-screen here (ingredients, title, description and steps)
    // before the recipe is shown or saved, so a generator regression
    // cannot hand the user a recipe that breaks their allergies or
    // hard diets.
    const screenTexts = generatedRecipeScreenTexts(result.recipe);
    const allergyConflict = findAllergyConflict(screenTexts, allergyList);
    if (allergyConflict) {
      throw AppError.badGateway(
        `The recipe the AI created contained ${allergyConflict.ingredient}, which conflicts with your saved ${allergyConflict.allergy} allergy, so it was not saved. Please try again.`
      );
    }
    const dietaryConflict = findDietaryConflict(screenTexts, dietary);
    if (dietaryConflict) {
      throw AppError.badGateway(
        `The recipe the AI created contained ${dietaryConflict.ingredient}, which does not fit your ${dietaryConflict.preference} preference, so it was not saved. Please try again.`
      );
    }

    if (req.body.save === false) {
      const draft = {
        title: result.recipe.title.trim().slice(0, 200),
        description: (result.recipe.description ?? '').slice(0, 2000),
        cuisine: result.recipe.cuisine
          ? String(result.recipe.cuisine).toLowerCase().trim().slice(0, 50)
          : undefined,
        tags: (result.recipe.tags ?? []).map((t) => String(t).toLowerCase()).slice(0, 20),
        ingredients: (result.recipe.ingredients ?? []).map((i) => ({
          name: String(i.name ?? '')
            .toLowerCase()
            .trim()
            .slice(0, 100),
          quantity: typeof i.quantity === 'number' && i.quantity >= 0 ? i.quantity : undefined,
          unit: i.unit ? String(i.unit).toLowerCase().trim().slice(0, 20) : undefined,
        })),
        instructions: (result.recipe.instructions ?? []).map((s) => String(s)).filter(Boolean),
        prepTime: Math.max(0, Math.min(1440, Math.trunc(result.recipe.prep_time ?? 15))),
        cookTime: Math.max(0, Math.min(1440, Math.trunc(result.recipe.cook_time ?? 20))),
        servings: Math.max(1, Math.min(100, Math.trunc(result.recipe.servings ?? 2))),
        difficulty: result.recipe.difficulty ?? 'medium',
        nutrition: {
          calories: result.recipe.nutrition?.calories ?? undefined,
          protein: result.recipe.nutrition?.protein ?? undefined,
          carbs: result.recipe.nutrition?.carbs ?? undefined,
          fat: result.recipe.nutrition?.fat ?? undefined,
        },
        imageUrl: result.recipe.image_url ?? undefined,
        imageCredit: normalizeImageCredit(result.recipe.image_credit),
        source: 'ai-generated',
      };

      res.status(200).json({
        success: true,
        recipe: draft,
        usedQuery,
        generated: true,
        saved: false,
      });
      return;
    }

    const saved = await saveGeneratedRecipe(
      req.user.sub,
      result.recipe,
      query,
      allergyList,
      dietary
    );
    if (!saved) {
      throw AppError.badGateway(
        'We could not create that recipe. Please try a different name.'
      );
    }

    res.status(201).json({
      success: true,
      recipe: saved,
      usedQuery,
      generated: true,
      saved: true,
    });
    // RAG sync fires inside saveGeneratedRecipe (shared with chat).
  }
);

export const updateRecipe = asyncHandler<{ id: string }, unknown, UpdateRecipeInput>(
  async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const recipe = await Recipe.findById(req.params.id);
    if (!recipe) throw AppError.notFound('Recipe not found');

    // Only the admin edits a library recipe directly. A regular user's
    // edit is held as a suggestion for the admin (see below), whoever
    // owns the recipe — including community recipes.
    const isAdmin = req.user.role === 'admin';

    // Editing a recipe to a title that already belongs to another recipe
    // stays blocked (unlike create, which becomes a suggestion): the
    // edit would silently merge two recipes. Checked before verification
    // so a doomed edit does not burn an AI call.
    if (req.body.title !== undefined) {
      const collision = await findDuplicateRecipe(req.body.title, String(recipe._id));
      if (collision) {
        throw AppError.conflict(`A recipe with this title already exists: ${collision.title}.`, {
          existingRecipe: collision,
        });
      }
    }

    const candidate = {
      title: req.body.title ?? recipe.title,
      description: req.body.description ?? recipe.description,
      cuisine: req.body.cuisine ?? recipe.cuisine,
      ingredients: (req.body.ingredients ?? recipe.ingredients) as Array<{
        name: string;
        quantity?: number;
        unit?: string;
      }>,
      instructions: req.body.instructions ?? recipe.instructions,
      prepTime: req.body.prepTime ?? recipe.prepTime,
      cookTime: req.body.cookTime ?? recipe.cookTime,
      servings: req.body.servings ?? recipe.servings,
      // The existing image carries over on a partial edit; an imageless
      // recipe stays rejected until the edit adds one.
      imageUrl: req.body.imageUrl ?? recipe.imageUrl,
    };
    const verification = await assertRecipeSafe(candidate);

    if (!isAdmin) {
      // Hold the edit as a suggestion: the full merged recipe (the
      // submitted fields over the current ones) so the admin sees the
      // complete proposed version, exactly like a duplicate submission.
      // The library recipe itself is untouched until the admin applies.
      const suggestion = await RecipeSuggestion.create({
        title: candidate.title,
        description: candidate.description,
        ingredients: candidate.ingredients,
        instructions: candidate.instructions,
        cuisine: candidate.cuisine,
        tags: req.body.tags ?? recipe.tags ?? [],
        prepTime: candidate.prepTime,
        cookTime: candidate.cookTime,
        servings: candidate.servings,
        nutrition: req.body.nutrition ?? recipe.nutrition,
        imageUrl: candidate.imageUrl,
        imageSource: deriveImageSource(candidate.imageUrl),
        imageCredit:
          req.body.imageUrl !== undefined && req.body.imageUrl !== recipe.imageUrl
            ? normalizeImageCredit(req.body.imageCredit)
            : (normalizeImageCredit(req.body.imageCredit) ?? recipe.imageCredit),
        difficulty: req.body.difficulty ?? recipe.difficulty ?? 'medium',
        targetRecipeId: recipe._id,
        baseRecipeUpdatedAt: recipe.updatedAt,
        baseRecipeVersion: recipe.__v,
        suggestedBy: req.user.sub,
        status: 'pending',
      });
      res.status(200).json({
        success: true,
        suggestion: true,
        suggestionId: String(suggestion._id),
        message: 'Your edit was sent to the admin for review.',
        recipe: publicRecipe(recipeToPlain(recipe), false),
      });
      return;
    }

    const previousImageUrl = recipe.imageUrl;
    const previousImageCredit = recipe.imageCredit;
    Object.assign(recipe, req.body);
    // Re-derive the image source when the image changed; a new remote URL
    // carries its origin. (Legacy `/static/...` values can no longer be
    // written — the validator only accepts https URLs.)
    if (req.body.imageUrl !== undefined) {
      recipe.imageSource = deriveImageSource(req.body.imageUrl) ?? recipe.imageSource;
      // Credit belongs to the old file; never carry it onto a new image.
      // Resubmitting the same URL without a credit keeps the stored one.
      recipe.imageCredit =
        req.body.imageUrl !== previousImageUrl
          ? normalizeImageCredit(req.body.imageCredit)
          : (normalizeImageCredit(req.body.imageCredit) ?? previousImageCredit);
    } else if (req.body.imageCredit !== undefined) {
      recipe.imageCredit = normalizeImageCredit(req.body.imageCredit);
    }
    // The AI has now reviewed this edit (or was unavailable again): the flag
    // reflects the latest check, so a successful AI review clears it.
    recipe.aiReviewPending = verification.aiUnavailable === true;
    recipe.verification = toStoredVerification(verification);
    recipe.tags = applyVerificationTag(recipe.tags, verification.verdict);
    try {
      await recipe.save();
    } catch (err) {
      // Concurrent rename won the normalizedTitle index, or a concurrent
      // edit bumped __v: both are 409, never 500.
      if (isDuplicateKeyError(err)) {
        const collision = await findDuplicateRecipe(recipe.title, String(recipe._id));
        throw AppError.conflict(
          collision
            ? `A recipe with this title already exists: ${collision.title}.`
            : 'A recipe with this title already exists.',
          collision ? { existingRecipe: collision } : undefined
        );
      }
      if (err instanceof Error && err.name === 'VersionError') {
        throw AppError.conflict('Recipe changed while saving. Reload and try again.');
      }
      throw err;
    }
    res.json({ success: true, recipe });
    void syncRecipesToRag();
  }
);

export const verifyRecipeController = asyncHandler<unknown, unknown, VerifyRecipeInput>(
  async (req, res) => {
    const result = await verifyRecipe(req.body);
    res.json(result);
  }
);

export const estimateNutritionController = asyncHandler<
  unknown,
  unknown,
  EstimateNutritionSchemaInput
>(async (req, res) => {
  const result = await estimateNutrition(req.body);
  res.json(result);
});

function requireAdminRecipe(req: { user?: { role?: string } }) {
  if (!req.user) throw AppError.unauthorized();
  if (req.user.role !== 'admin') {
    throw AppError.forbidden('Only an admin can archive or delete recipes.');
  }
}

async function loadAdminRecipe(id: string) {
  const recipe = await Recipe.findById(id);
  if (!recipe) throw AppError.notFound('Recipe not found');
  return recipe;
}

function lifecycleResponse(recipe: NonNullable<Awaited<ReturnType<typeof Recipe.findById>>>, notified: number) {
  return { success: true, recipe: recipeToPlain(recipe), notified };
}

export const archiveRecipe = asyncHandler<{ id: string }>(async (req, res) => {
  requireAdminRecipe(req);
  const recipe = await loadAdminRecipe(req.params.id);
  let notified = 0;
  if (!recipe.archivedAt && !recipe.deletionScheduledAt) {
    recipe.archivedAt = new Date();
    await recipe.save();
    notified = await notifyRecipeLifecycle({
      recipe,
      type: 'recipe-archived',
      actorId: req.user!.sub,
      email: true,
    });
    void syncRecipesToRag();
  }
  res.json(lifecycleResponse(recipe, notified));
});

export const unarchiveRecipe = asyncHandler<{ id: string }>(async (req, res) => {
  requireAdminRecipe(req);
  const recipe = await loadAdminRecipe(req.params.id);
  if (recipe.archivedAt && !recipe.deletionScheduledAt) {
    recipe.archivedAt = null;
    await recipe.save();
    void syncRecipesToRag();
  }
  res.json(lifecycleResponse(recipe, 0));
});

export const scheduleRecipeDeletion = asyncHandler<{ id: string }>(async (req, res) => {
  requireAdminRecipe(req);
  const recipe = await loadAdminRecipe(req.params.id);
  let notified = 0;
  if (!recipe.deletionScheduledAt) {
    const requestedDays = (req.body as { days?: unknown } | undefined)?.days;
    const days =
      typeof requestedDays === 'number' && requestedDays >= 0 && requestedDays <= 365
        ? requestedDays
        : RECIPE_DELETION_GRACE_DAYS;
    recipe.archivedBeforeDeletion = Boolean(recipe.archivedAt);
    recipe.deletionRequestedAt = new Date();
    recipe.deletionClaimedAt = null;
    recipe.deletionScheduledAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
    await recipe.save();
    notified = await notifyRecipeLifecycle({
      recipe,
      type: 'recipe-deletion-scheduled',
      actorId: req.user!.sub,
      email: true,
    });
    void syncRecipesToRag();
  }
  res.json(lifecycleResponse(recipe, notified));
});

export const cancelRecipeDeletion = asyncHandler<{ id: string }>(async (req, res) => {
  requireAdminRecipe(req);
  const existing = await loadAdminRecipe(req.params.id);
  let notified = 0;
  if (existing.deletionScheduledAt) {
    // Atomic: only cancel if the deletion job has not claimed it, or
    // its claim expired (worker died mid-delete). A fresh claim 409s.
    const recipe = await Recipe.findOneAndUpdate(
      {
        _id: existing._id,
        deletionScheduledAt: { $ne: null },
        ...deletionClaimableFilter(),
      },
      [
        {
          $set: {
            deletionScheduledAt: null,
            deletionRequestedAt: null,
            deletionClaimedAt: null,
            archivedAt: { $cond: ['$archivedBeforeDeletion', '$archivedAt', null] },
            archivedBeforeDeletion: false,
          },
        },
      ],
      { new: true }
    );
    if (!recipe) {
      throw new AppError('This recipe is already being deleted, so it can no longer be cancelled.', 409);
    }
    notified = await notifyRecipeLifecycle({
      recipe,
      type: 'recipe-deletion-cancelled',
      actorId: req.user!.sub,
      email: false,
    });
    void syncRecipesToRag();
    res.json(lifecycleResponse(recipe, notified));
    return;
  }
  res.json(lifecycleResponse(existing, notified));
});

export const deleteRecipe = asyncHandler<{ id: string }>(async (req, res) => {
  // Admin-only instant hard delete ("Delete now"), with dangling-ref
  // cleanup and a tombstone — see services/recipeLifecycle.
  requireAdminRecipe(req);
  const recipe = await loadAdminRecipe(req.params.id);
  await hardDeleteRecipe(recipe);
  res.json({ success: true, message: 'Recipe deleted' });
});

/**
 * Save / unsave a recipe as a favorite. Idempotent both ways: saving an
 * already-saved recipe and unsaving one that was never saved both succeed
 * and return the current list. Saving a missing recipe 404s. Unsaving a
 * missing recipe still succeeds when its ID is in the user's favorites —
 * the recipe was deleted after being favorited, and the dangling ID must
 * be clearable; unsaving a missing, never-favorited ID keeps the 404.
 */
async function setFavorite(req: { user?: { sub: string }; params: { id: string } }, save: boolean) {
  if (!req.user) throw AppError.unauthorized();
  const recipeId = new Types.ObjectId(req.params.id);
  const exists = await Recipe.exists({ _id: recipeId });
  if (save && !exists) throw AppError.notFound('Recipe not found');
  // Atomic $addToSet/$pull, returning the updated list from the same
  // operation: two tabs changing favorites concurrently each apply
  // their own delta instead of the later whole-array write discarding
  // the earlier change.
  if (!save && !exists) {
    // Dangling-id clear: only succeeds when the id is actually in the
    // list; a missing, never-favorited id keeps the 404.
    const updated = await User.findOneAndUpdate(
      { _id: req.user.sub, favoriteRecipes: recipeId },
      { $pull: { favoriteRecipes: recipeId } },
      { new: true }
    ).select('favoriteRecipes');
    if (!updated) {
      if (!(await User.exists({ _id: req.user.sub }))) {
        throw AppError.notFound('User not found');
      }
      throw AppError.notFound('Recipe not found');
    }
    return (updated.favoriteRecipes ?? []).map(String);
  }
  const updated = await User.findByIdAndUpdate(
    req.user.sub,
    save ? { $addToSet: { favoriteRecipes: recipeId } } : { $pull: { favoriteRecipes: recipeId } },
    { new: true }
  ).select('favoriteRecipes');
  if (!updated) throw AppError.notFound('User not found');
  return (updated.favoriteRecipes ?? []).map(String);
}

export const addFavoriteRecipe = asyncHandler<{ id: string }>(async (req, res) => {
  const favoriteRecipes = await setFavorite(req, true);
  res.json({ success: true, favoriteRecipes });
});

export const removeFavoriteRecipe = asyncHandler<{ id: string }>(async (req, res) => {
  const favoriteRecipes = await setFavorite(req, false);
  res.json({ success: true, favoriteRecipes });
});

/**
 * Re-verify recipes whose AI check was unavailable when they were published
 * (`aiReviewPending`). Runs the full AI verification on each pending recipe.
 * A verified result clears the needs-review tag; any other verdict keeps the
 * tag, because the AI has now reviewed it and found a real issue. If the AI
 * is still unavailable, the recipes stay pending. The run is recorded for
 * the admin status page (GET /api/admin/reverify-status) — the manual
 * trigger and the 10-minute interval run both land here. Returns a summary.
 */
export interface ReverifySummary {
  checked: number;
  cleared: number;
  stillPending: number;
  failed: number;
  /** True when another run held the lock and this call did no work. */
  skipped?: boolean;
}

let reverifyInFlight: Promise<ReverifySummary> | null = null;

export function reverifyPendingRecipes(): Promise<ReverifySummary> {
  // In-process lock: concurrent manual/interval triggers share one run.
  if (reverifyInFlight) return reverifyInFlight;
  reverifyInFlight = runReverifyPending().finally(() => {
    reverifyInFlight = null;
  });
  return reverifyInFlight;
}

async function runReverifyPending(): Promise<ReverifySummary> {
  // Persisted claim: another instance's run also blocks this one.
  const token = randomUUID();
  let claimed = false;
  try {
    claimed = await claimReverifyRun(token);
  } catch {
    claimed = false;
  }
  if (!claimed) {
    const stillPending = await Recipe.countDocuments({ aiReviewPending: true }).catch(() => 0);
    return { checked: 0, cleared: 0, stillPending, failed: 0, skipped: true };
  }
  let checked = 0;
  let cleared = 0;
  let failed = 0;
  let stillPending = 0;
  try {
    const pending = await Recipe.find({ aiReviewPending: true });
    for (const recipe of pending) {
      // Per-item isolation: one conflict/failure never aborts the run;
      // summary + RAG below still execute.
      try {
        const result = await verifyRecipe({
          title: recipe.title,
          description: recipe.description,
          cuisine: recipe.cuisine,
          ingredients: (recipe.ingredients || []).map((i) => ({
            name: i.name,
            quantity: i.quantity,
            unit: i.unit,
          })),
          instructions: recipe.instructions || [],
          prepTime: recipe.prepTime,
          cookTime: recipe.cookTime,
          servings: recipe.servings,
          imageUrl: recipe.imageUrl,
        });
        if (result.aiUnavailable) break;
        // Version-conditional: content changed during verification means
        // the verdict is stale — leave pending for the next run.
        const updated = await Recipe.findOneAndUpdate(
          { _id: recipe._id, __v: recipe.__v ?? 0, aiReviewPending: true },
          {
            $set: {
              aiReviewPending: false,
              verification: toStoredVerification(result),
              tags: applyVerificationTag(recipe.tags, result.verdict),
            },
            $inc: { __v: 1 },
          },
          { new: true }
        );
        if (!updated) {
          failed++;
          continue;
        }
        checked++;
        if (result.verdict === 'verified') cleared++;
      } catch {
        failed++;
      }
    }
  } finally {
    stillPending = await Recipe.countDocuments({ aiReviewPending: true }).catch(() => 0);
    await recordReverifyRun({ checked, cleared, stillPending, failed });
    if (checked > 0) void syncRecipesToRag();
    await releaseReverifyRun(token);
  }
  return { checked, cleared, stillPending, failed };
}

export const reverifyPendingRecipesController = asyncHandler(async (_req, res) => {
  const summary = await reverifyPendingRecipes();
  res.json({ success: true, ...summary });
});
