import { useMutation, useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { evictRecipeFromOfflineCache } from '@/lib/recipeCacheEviction';
import { useAuthStore } from '@/stores/authStore';
import type { Recipe, Difficulty, ImageCredit } from '@/types';

export interface ListRecipesParams {
  q?: string;
  cuisine?: string;
  tag?: string;
  maxPrepTime?: number;
  difficulty?: Difficulty;
  sort?: 'recent' | 'fastest' | 'relevance';
  favoritesOnly?: boolean;
  page?: number;
  limit?: number;
}

export interface ListRecipesResponse {
  success: true;
  page: number;
  limit: number;
  total: number;
  pages: number;
  items: Recipe[];
}

// The server returns lean documents with `_id`; normalize to `id` for the UI.
function normalize<T extends { _id?: string; id?: string }>(doc: T): T & { id: string } {
  const id = doc.id ?? doc._id ?? '';
  return { ...doc, id };
}

/** Favorites lists are account-specific, so their cache key carries the
 * signed-in user id (an account switch can never read the previous
 * account's favorites). Public lists share one key. The leading
 * 'recipes' segment keeps prefix invalidations matching both. */
export function recipesQueryKey(params: ListRecipesParams, userId: string | undefined) {
  return [
    'recipes',
    params.favoritesOnly ? `user:${userId ?? 'guest'}` : 'public',
    params,
  ] as const;
}

export function useRecipes(params: ListRecipesParams, enabled = true) {
  const userId = useAuthStore((s) => s.user?.id);
  return useQuery({
    queryKey: recipesQueryKey(params, userId),
    enabled,
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<ListRecipesResponse> => {
      const cleaned: Record<string, string | number> = {};
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== '' && v !== null) cleaned[k] = v as string | number;
      }
      const { data } = await api.get<ListRecipesResponse>('/recipes', { params: cleaned });
      return { ...data, items: data.items.map(normalize) };
    },
  });
}

/**
 * Every recipe matching the server filters, fetched page by page
 * (100 at a time, the server cap) until the reported total is loaded.
 * Used when a filter can only run in the browser (cookable, cooking
 * time, meal type, dietary, allergen, guest favorites) so it checks
 * the full library before pagination instead of one loaded page.
 */
export function useAllRecipes(
  params: Omit<ListRecipesParams, 'page' | 'limit'>,
  enabled: boolean
) {
  const userId = useAuthStore((s) => s.user?.id);
  return useQuery({
    queryKey: ['recipes', 'all', params.favoritesOnly ? `user:${userId ?? 'guest'}` : 'public', params],
    enabled,
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<{ items: Recipe[]; total: number }> => {
      const cleaned: Record<string, string | number> = {};
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== '' && v !== null) cleaned[k] = v as string | number;
      }
      const items: Recipe[] = [];
      let total = Number.POSITIVE_INFINITY;
      // Safety stop only; the loop normally ends at the reported total.
      for (let page = 1; items.length < total && page <= 100; page += 1) {
        const { data } = await api.get<ListRecipesResponse>('/recipes', {
          params: { ...cleaned, page, limit: 100 },
        });
        total = data.total;
        if (data.items.length === 0) break;
        items.push(...data.items.map(normalize));
      }
      return { items, total: Number.isFinite(total) ? total : items.length };
    },
  });
}


export interface SemanticSearchResponse {
  success: true;
  mode: 'meaning' | 'keyword-fallback';
  query: string;
  count: number;
  note?: string;
  /** Relaxation keys the server applied (echo of the request, safety keys removed). */
  appliedRelax?: string[];
  /** Relaxation keys the server refused, with plain-English reasons. */
  ignoredRelax?: Array<{ key: string; reason: string }>;
  items: Array<
    Recipe & {
      searchScore?: number;
      searchReason?: string;
      /**
       * Backend relaxation metadata: preferences this recipe misses.
       * Non-empty means it is an alternative, not an exact match
       * (see lib/searchClassification). Absent on a plain search.
       */
      relaxed?: Array<{ key: string; label: string; degree?: number }>;
      /** Plain-English labels for what this recipe still satisfies. */
      kept?: string[];
    }
  >;
}

/**
 * "Search by meaning": the server ranks library recipes with the AI
 * service's TF-IDF + LSA index (no LLM, guests allowed) and falls back
 * to keyword matches when that service is down — `mode` says which.
 */
export function useSemanticSearch(
  query: string,
  allergies: string[],
  enabled: boolean,
  dietaryPreferences: string[] = [],
  // Non-safety constraints the user allows relaxing if nothing
  // matches exactly ('time', 'cuisine', 'main-ingredient'). Sent as
  // the `relax` query parameter and in the body; allergies and
  // dietary rules are safety rules and are never in this list.
  relax: string[] = []
) {
  return useQuery({
    queryKey: ['recipes', 'meaning-search', query, allergies, dietaryPreferences, relax],
    enabled: enabled && query.trim().length > 0,
    // No keepPreviousData: the previous query's results must never
    // show under a new description. The abort signal cancels the
    // in-flight request when the query changes, so a slow earlier
    // response cannot land after (and overwrite) a newer one.
    queryFn: async ({ signal }): Promise<SemanticSearchResponse> => {
      const { data } = await api.post<SemanticSearchResponse>(
        '/ai/recipes/search',
        {
          query: query.trim(),
          top_k: 48,
          allergies,
          dietary_preferences: dietaryPreferences,
          relax,
        },
        { signal, params: { relax: relax.length > 0 ? relax.join(',') : 'none' } }
      );
      return { ...data, items: data.items.map(normalize) };
    },
  });
}

export function useRecipe(id: string | undefined) {
  return useQuery({
    queryKey: ['recipe', id],
    enabled: Boolean(id),
    queryFn: async (): Promise<Recipe> => {
      try {
        const { data } = await api.get<{ recipe: Recipe }>(`/recipes/${id}`);
        return normalize(data.recipe);
      } catch (err) {
        // Definitive 404: the cached detail must not resurrect offline.
        const status = (err as { response?: { status?: number } })?.response?.status;
        if (status === 404 && id) await evictRecipeFromOfflineCache(id);
        throw err;
      }
    },
  });
}

export interface RecipeInput {
  title: string;
  description?: string;
  ingredients: { name: string; quantity?: number; unit?: string; notes?: string }[];
  instructions: string[];
  prepTime: number;
  cookTime: number;
  servings: number;
  cuisine?: string;
  tags?: string[];
  difficulty?: Difficulty;
  nutrition?: Recipe['nutrition'];
  imageUrl?: string;
  imageCredit?: ImageCredit;
}

export function useCreateRecipe() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: RecipeInput): Promise<CreateRecipeResult> => {
      const { data } = await api.post<CreateRecipeResponse>('/recipes', input);
      // An exact duplicate never becomes a second recipe: the server
      // holds it as a suggestion for the admin and returns the existing
      // recipe instead, so the form can point at it.
      if (data.duplicate) {
        return {
          duplicate: true,
          suggestionId: data.suggestionId as string,
          existingRecipe: data.existingRecipe as ExistingRecipeRef,
        };
      }
      return {
        duplicate: false,
        recipe: normalize(data.recipe as Recipe),
        warnings: data.warnings ?? [],
      };
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['recipes'] });
    },
  });
}

/** The public identity of an existing recipe, for links and messages. */
export interface ExistingRecipeRef {
  _id: string;
  title: string;
  slug: string;
}

interface CreateRecipeResponse {
  duplicate?: boolean;
  suggestionId?: string;
  existingRecipe?: ExistingRecipeRef;
  recipe?: Recipe;
  warnings?: ExistingRecipeRef[];
}

/** A create either saves a recipe (possibly with near-match warnings)
 * or holds an exact duplicate as an admin suggestion. */
export type CreateRecipeResult =
  | {
      duplicate: true;
      suggestionId: string;
      existingRecipe: ExistingRecipeRef;
    }
  | {
      duplicate: false;
      recipe: Recipe;
      warnings: ExistingRecipeRef[];
    };

export interface BulkCreateRecipesResult {
  success: true;
  count: number;
  recipes: Recipe[];
  /** Exact duplicates in the batch, skipped — the batch still imported the rest. */
  skipped?: Array<{
    title: string;
    reason: string;
    existingRecipe: ExistingRecipeRef | null;
  }>;
}

export function useBulkCreateRecipes() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (recipes: RecipeInput[]): Promise<BulkCreateRecipesResult> => {
      const { data } = await api.post<BulkCreateRecipesResult>('/recipes/bulk', { recipes });
      return {
        ...data,
        recipes: data.recipes.map(normalize),
      };
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['recipes'] });
    },
  });
}

export type UpdateRecipeResult =
  | { suggestion: true; suggestionId: string; message: string; recipe: Recipe }
  | { suggestion: false; recipe: Recipe };

export function useUpdateRecipe(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: Partial<RecipeInput>): Promise<UpdateRecipeResult> => {
      const { data } = await api.patch<{
        suggestion?: boolean;
        suggestionId?: string;
        message?: string;
        recipe: Recipe;
      }>(`/recipes/${id}`, input);
      // A non-admin edit is held as a suggestion for the admin; the
      // recipe in the response is the unchanged library recipe.
      if (data.suggestion) {
        return {
          suggestion: true,
          suggestionId: data.suggestionId as string,
          message: data.message ?? 'Your edit was sent to the admin for review.',
          recipe: normalize(data.recipe),
        };
      }
      return { suggestion: false, recipe: normalize(data.recipe) };
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['recipes'] });
      qc.invalidateQueries({ queryKey: ['recipe', id] });
    },
  });
}

export function useDeleteRecipe() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (target: string | { id: string; slug?: string }) => {
      const id = typeof target === 'string' ? target : target.id;
      await api.delete(`/recipes/${id}`);
      return target;
    },
    onSuccess: async (target) => {
      // Drop the deleted detail from cache so reopening it cannot show
      // the stale recipe, and wait for list invalidation before the
      // caller navigates back to Recipes. The API serves the recipe
      // by id and by slug, so evict both aliases offline.
      const id = typeof target === 'string' ? target : target.id;
      const slug = typeof target === 'string' ? undefined : target.slug;
      qc.removeQueries({ queryKey: ['recipe', id] });
      if (slug) qc.removeQueries({ queryKey: ['recipe', slug] });
      await evictRecipeFromOfflineCache(slug ? [id, slug] : id);
      await qc.invalidateQueries({ queryKey: ['recipes'] });
    },
  });
}

export type RecipeLifecycleAction =
  | 'archive'
  | 'unarchive'
  | 'schedule-deletion'
  | 'cancel-deletion';

/** Admin archive / scheduled-deletion actions on a library recipe. */
export function useRecipeLifecycle() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (args: { id: string; action: RecipeLifecycleAction }) => {
      const { data } = await api.post<{ recipe: Recipe; notified: number }>(
        `/recipes/${args.id}/${args.action}`
      );
      return { ...data, recipe: normalize(data.recipe) };
    },
    onSuccess: (_data, args) => {
      qc.invalidateQueries({ queryKey: ['recipes'] });
      qc.invalidateQueries({ queryKey: ['recipe', args.id] });
      qc.invalidateQueries({ queryKey: ['mealplans'] });
    },
  });
}

export interface GenerateRecipeInput {
  query: string;
  dietaryPreferences?: string[];
  allergies?: string[];
  /** False = do not load profile preferences/allergies server-side. */
  useProfilePreferences?: boolean;
  save?: boolean;
}

export interface GenerateRecipeResult {
  recipe: Recipe;
  /** The query the AI service actually used (may differ from the input if
   * a compound request was simplified on retry). */
  usedQuery: string;
  generated: true;
}

/**
 * AI-driven recipe generation. Called from the planner's recipe picker
 * ("Generate with AI" button) and any future "Create with AI" flow.
 *
 * On success the new recipe is persisted server-side and added to the
 * cache; the returned object includes its real MongoDB id so the caller
 * can immediately assign it to a meal slot.
 */
export function useGenerateRecipe() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: GenerateRecipeInput): Promise<GenerateRecipeResult> => {
      const { data } = await api.post<{
        success: true;
        recipe: Recipe;
        usedQuery: string;
        generated: true;
      }>('/recipes/generate', input, { timeout: 60_000 });
      return {
        recipe: normalize(data.recipe),
        usedQuery: data.usedQuery,
        generated: true,
      };
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['recipes'] });
    },
  });
}

export interface RecipeVerificationIssue {
  severity: 'error' | 'warning' | 'info';
  category: 'safety' | 'edibility' | 'coherence' | 'instructions' | 'completeness' | 'allergen';
  message: string;
  field?: string;
}

export interface VerifyRecipeInput {
  title: string;
  description?: string;
  cuisine?: string;
  ingredients: Array<{ name: string; quantity?: number; unit?: string }>;
  instructions: string[];
  prepTime?: number;
  cookTime?: number;
  servings?: number;
  imageUrl?: string;
}

export interface VerifyRecipeResponse {
  success: boolean;
  is_valid: boolean;
  score: number;
  verdict: 'verified' | 'needs_review' | 'rejected';
  summary: string;
  issues: RecipeVerificationIssue[];
  detected_allergens: string[];
  suggestions: string[];
}

export function useVerifyRecipe() {
  return useMutation({
    mutationFn: async (input: VerifyRecipeInput): Promise<VerifyRecipeResponse> => {
      const { data } = await api.post<VerifyRecipeResponse>('/recipes/verify', input);
      return data;
    },
  });
}

export interface EstimateNutritionInput {
  title?: string;
  ingredients: Array<{ name: string; quantity?: number; unit?: string }>;
  servings?: number;
}

export interface EstimateNutritionResponse {
  success: boolean;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber?: number;
  sodium?: number;
  servings: number;
}

export function useEstimateNutrition() {
  return useMutation({
    mutationFn: async (input: EstimateNutritionInput): Promise<EstimateNutritionResponse> => {
      const { data } = await api.post<EstimateNutritionResponse>('/recipes/estimate-nutrition', input);
      return data;
    },
  });
}


