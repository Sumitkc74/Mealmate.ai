import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, getApiBaseUrl } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { startOfWeekMondayUTC, toIsoDate } from '@/lib/week';

// ---------------------------------------------------------------------------
// Shared union types matching the AI service
// ---------------------------------------------------------------------------

export type RecommendStrategy = 'tfidf' | 'lsa' | 'collab' | 'hybrid';
export type PlannerObjective = 'balanced' | 'eco' | 'budget' | 'pantry';

export interface SignalContribution {
  name: string;
  score: number;
  weight: number;
}

export interface SimilarRecipe {
  recipe_id: string;
  title: string;
  score: number;
  relevance_score?: number | null;
  availability_score?: number | null;
  matched_ingredients: string[];
  missing_ingredients?: string[];
  reason: string;
  signals?: SignalContribution[];
  /** Mongo _id when the recipe has been seeded into the local DB. */
  _id?: string;
}

export interface SimilarResponse {
  success: boolean;
  recipe_id: string;
  count: number;
  strategy: RecommendStrategy;
  results: SimilarRecipe[];
}

/**
 * Fetch similar recipes by slug from the AI service. Returns an empty array
 * gracefully when the recipe is not in the AI dataset (404).
 */
export function useSimilarRecipes(
  slug: string | undefined,
  topK = 5,
  strategy: RecommendStrategy = 'tfidf'
) {
  const isAuthed = useAuthStore((s) => Boolean(s.user));
  const guestAllergies = useGuestStore((s) => s.allergies);
  const guestPrefs = useGuestStore((s) => s.dietaryPreferences);
  // Guests send local allergies/preferences for screening; signed-in
  // profiles are read server-side.
  const allergies = isAuthed ? undefined : guestAllergies;
  const dietaryPreferences = isAuthed ? undefined : guestPrefs;
  return useQuery({
    queryKey: ['similar', slug, topK, strategy, allergies, dietaryPreferences],
    enabled: Boolean(slug),
    retry: 1,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<SimilarResponse> => {
      try {
        const { data } = await api.post<SimilarResponse>(
          `/ai/recipes/${encodeURIComponent(slug ?? '')}/similar`,
          {
            top_k: topK,
            strategy,
            ...(allergies ? { allergies } : {}),
            ...(dietaryPreferences ? { dietary_preferences: dietaryPreferences } : {}),
          }
        );
        return data;
      } catch (err) {
        // 404 (recipe not in AI dataset) is expected for user-created recipes.
        const status = (err as { response?: { status?: number } }).response?.status;
        if (status === 404) {
          return { success: true, recipe_id: slug ?? '', count: 0, strategy, results: [] };
        }
        throw err;
      }
    },
  });
}

export interface MealPlanSlot {
  slot: string;
  recipe_id: string;
  title: string;
  tags: string[];
  co2_kg?: number;
  cost_usd?: number;
  eco_score?: number;
  _id?: string;
}

export interface MealPlanDay {
  day: string;
  date?: string;
  meals: MealPlanSlot[];
  co2_kg?: number;
  cost_usd?: number;
}

export interface SustainabilitySummary {
  co2_kg: number;
  cost_usd: number;
  eco_score: number;
  meals: number;
  /** Ingredient occurrences scored, and how many used an assumed amount
   * (no usable quantity in the recipe) instead of the recipe's amount.
   * Absent when the footprint came from an older service response. */
  ingredient_count?: number;
  fallback_ingredient_count?: number;
  /** Ingredients matched to sustainability data (vs generic default),
   * and the known-quantity vs assumed-amount split. Absent when the
   * footprint came from an older service response. */
  matched_ingredient_count?: number;
  matched_percent?: number;
  known_quantity_count?: number;
  estimated_quantity_count?: number;
  density_estimated_count?: number;
}

export interface MealPlanResponse {
  success: boolean;
  strategy: 'heuristic' | 'llm';
  objective?: PlannerObjective;
  weights?: Record<string, number>;
  days: MealPlanDay[];
  sustainability?: SustainabilitySummary;
}

/** Generate a 1-7 day meal plan based on the user's pantry / preferences. */
export function useGenerateWeekPlan() {
  return useMutation({
    mutationFn: async (vars: {
      useLlm?: boolean;
      objective?: PlannerObjective;
      includeSnacks?: boolean;
      includeDrinks?: boolean;
      durationDays?: number;
      startDate?: string;
      weights?: Record<string, number>;
    }): Promise<MealPlanResponse> => {
      const { data } = await api.post<MealPlanResponse>('/ai/plan/week', {
        use_llm: vars.useLlm ?? false,
        objective: vars.objective ?? 'balanced',
        include_snacks: vars.includeSnacks ?? false,
        include_drinks: vars.includeDrinks ?? false,
        duration_days: Math.min(7, Math.max(1, vars.durationDays ?? 7)),
        start_date: vars.startDate,
        weights: vars.weights,
        useProfile: true,
      });
      return data;
    },
  });
}

// ---------------------------------------------------------------------------
// Cooking-assistant chat
// ---------------------------------------------------------------------------

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatSuggestion {
  label: string;
  prompt: string;
}

/** Ingredient row inside an `AppliedAction.recipe`. */
export interface AppliedActionIngredient {
  name: string;
  quantity?: number;
  unit?: string;
}

/** Result of the server applying an `add_to_plan` action to MongoDB. */
export interface AppliedAction {
  type: 'add_to_plan';
  status: 'applied' | 'recipe_not_found' | 'invalid' | 'error';
  requested: {
    recipe_query: string;
    day: string;
    slot: string;
    week_offset: number;
  };
  recipe?: {
    id: string;
    slug: string;
    title: string;
    calories: number | null;
    ingredients: AppliedActionIngredient[];
    imageUrl?: string;
    /** True when this recipe was newly drafted by the AI for this request. */
    generated?: boolean;
  };
  mealPlanId?: string;
  weekStartDate?: string;
  message?: string;
}

export interface RecipeReference {
  id: string;
  slug?: string;
  title: string;
}

export interface ChatResponse {
  success: boolean;
  reply: string;
  /** Library recipes named in the reply, for linking. */
  recipe_references?: RecipeReference[];
  strategy: 'llm' | 'fallback';
  suggestions: ChatSuggestion[];
  /** Server-applied side-effects (e.g. recipes added to the plan). */
  applied_actions?: AppliedAction[];
}

/**
 * Client clock context for chat requests: the browser's IANA timezone
 * and the local Monday (`YYYY-MM-DD`) of the current week. The server
 * forwards both into chatActions so "today" / "this week" resolve in
 * the user's timezone, not UTC (Sunday afternoon in the Americas is
 * already Monday in UTC).
 */
export function clientChatContext(now: Date = new Date()): {
  timezone?: string;
  weekStartDate: string;
} {
  let timezone: string | undefined;
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    timezone = undefined;
  }
  return { timezone, weekStartDate: toIsoDate(startOfWeekMondayUTC(now)) };
}

export function useAssistantChat() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (vars: {
      messages: ChatMessage[];
      recipe_context?: string;
    }): Promise<ChatResponse> => {
      const { data } = await api.post<ChatResponse>('/ai/chat', {
        messages: vars.messages,
        recipe_context: vars.recipe_context,
        useProfile: true,
        ...clientChatContext(),
      });
      return data;
    },
    onSuccess: (data) => {
      // If the assistant successfully applied any plan mutation, refresh
      // the affected queries so the Planner page reflects the change.
      if (data.applied_actions?.some((a) => a.status === 'applied')) {
        queryClient.invalidateQueries({ queryKey: ['mealplans'] });
        queryClient.invalidateQueries({ queryKey: ['mealplan'] });
        queryClient.invalidateQueries({ queryKey: ['grocery'] });
        // If the AI generated a new recipe, the recipes list also changed.
        if (data.applied_actions.some((a) => a.recipe?.generated)) {
          queryClient.invalidateQueries({ queryKey: ['recipes'] });
        }
      }
    },
  });
}

export async function streamAssistantChat(
  vars: {
    messages: ChatMessage[];
    recipe_context?: string;
  },
  callbacks: {
    onToken: (chunk: string) => void;
    onDone: (data: ChatResponse) => void;
    onError: (err: unknown) => void;
  }
): Promise<void> {
  // Same-origin in production (the /api rewrite proxies to Render), so the
  // httpOnly auth cookie is first-party and is sent with the stream.
  const baseUrl = getApiBaseUrl();
  const response = await fetch(`${baseUrl}/ai/chat/stream`, {
    method: 'POST',
    // Send the httpOnly auth cookie (the server reads the JWT from it).
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messages: vars.messages,
      recipe_context: vars.recipe_context,
      useProfile: true,
      ...clientChatContext(),
    }),
  });

  if (!response.ok || !response.body) {
    throw new Error('The assistant is unavailable right now. Please try again in a moment.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  // The server is supposed to end every stream with a `done` event. If the
  // stream instead closes early (e.g. the AI service failed after the SSE
  // headers were sent), nothing would call onDone and the UI would sit on
  // "Assistant is typing" forever — so track it and surface an error.
  let sawDone = false;

  try {
    // Read the SSE stream until the reader reports done. `streamDone` is
    // assigned from every chunk, so the loop exits as soon as the server
    // closes the stream (a fetch failure is caught below instead).
    let streamDone = false;
    while (!streamDone) {
      const { done, value } = await reader.read();
      streamDone = done;
      if (streamDone) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        try {
          const payload = JSON.parse(line.slice(6));
          if (payload.type === 'token' && typeof payload.chunk === 'string') {
            callbacks.onToken(payload.chunk);
          } else if (payload.type === 'done') {
            sawDone = true;
            callbacks.onDone(payload as ChatResponse);
          }
        } catch {
          // ignore malformed chunk
        }
      }
    }
    if (!sawDone) {
      callbacks.onError(
        new Error('The assistant is unavailable right now. Please try again in a moment.')
      );
    }
  } catch (err) {
    callbacks.onError(err);
  }
}

// ---------------------------------------------------------------------------
// Smart pantry parser
// ---------------------------------------------------------------------------

export interface ParsedPantryItem {
  ingredient: string;
  quantity?: string | null;
  unit?: string | null;
  /** Model-reported, uncalibrated (vision only); not a probability. */
  confidence?: number | null;
  /** True when confidence is low/missing: check before adding. */
  uncertain?: boolean;
}

export interface PantryParseResponse {
  success: boolean;
  strategy: 'llm' | 'heuristic';
  items: ParsedPantryItem[];
}

export function useParsePantry() {
  return useMutation({
    mutationFn: async (text: string): Promise<PantryParseResponse> => {
      const { data } = await api.post<PantryParseResponse>('/ai/pantry/parse', { text });
      return data;
    },
  });
}

// ---------------------------------------------------------------------------
// AI capabilities (probes the live service to know if Gemini is wired up)
// ---------------------------------------------------------------------------

export interface AiCapabilities {
  success: boolean;
  llm: { provider: string | null; model: string | null; available: boolean };
  features: {
    recommend: boolean;
    similar: boolean;
    plan_week: boolean;
    chat: boolean;
    pantry_parse: boolean;
    pantry_vision?: boolean;
    footprint?: boolean;
    interactions?: boolean;
    metrics?: boolean;
    strategies?: RecommendStrategy[];
    planner_objectives?: PlannerObjective[];
  };
}

export function useAiCapabilities() {
  return useQuery({
    queryKey: ['ai', 'capabilities'],
    // A failed probe (usually a sleeping free-tier service) must not stick
    // for five minutes: re-check after a minute, and retry the waking
    // service instead of giving up on the first timeout.
    staleTime: 60_000,
    retry: 2,
    queryFn: async (): Promise<AiCapabilities> => {
      // 35s so the call can outlast the server-side 30s capabilities probe
      // plus a cold-starting AI service.
      const { data } = await api.get<AiCapabilities>('/ai/capabilities', {
        timeout: 35_000,
      });
      return data;
    },
  });
}

// ---------------------------------------------------------------------------
// Pantry vision (Gemini multimodal fridge photo → ingredient list)
// ---------------------------------------------------------------------------

export interface PantryVisionResponse {
  success: boolean;
  available: boolean;
  strategy: 'llm' | 'fallback';
  items: ParsedPantryItem[];
  message?: string;
}

export function useParsePantryImage() {
  return useMutation({
    mutationFn: async (vars: {
      imageBase64: string;
      hint?: string;
    }): Promise<PantryVisionResponse> => {
      const { data } = await api.post<PantryVisionResponse>('/ai/pantry/vision', {
        image_base64: vars.imageBase64,
        hint: vars.hint,
      });
      return data;
    },
  });
}

// ---------------------------------------------------------------------------
// Sustainability footprint for a single recipe
// ---------------------------------------------------------------------------

export interface IngredientFootprint {
  name: string;
  category: string;
  co2_kg: number;
  cost_usd: number;
  /** Mass counted after portions/servings scaling. */
  mass_kg?: number;
  amount_source?:
    | 'recipe_quantity'
    | 'density_estimate'
    | 'assumed_piece_weight'
    | 'assumed_100g';
  /** Matched the sustainability table (false = generic default factor). */
  matched?: boolean;
  /** Density (g/ml) used to convert a spoon/cup volume, when applicable. */
  density_g_per_ml?: number | null;
}

export interface RecipeFootprintResponse {
  success: boolean;
  recipe_id: string;
  title: string;
  co2_kg: number;
  cost_usd: number;
  eco_score: number;
  categories: string[];
  breakdown: IngredientFootprint[];
  servings?: number;
  portions?: number;
  ingredient_count?: number;
  fallback_ingredient_count?: number;
  matched_ingredient_count?: number;
  matched_percent?: number;
  known_quantity_count?: number;
  estimated_quantity_count?: number;
  density_estimated_count?: number;
}

export function useRecipeFootprint(slug: string | undefined) {
  return useQuery({
    queryKey: ['ai', 'footprint', slug],
    enabled: Boolean(slug),
    retry: 1,
    retryDelay: 3000,
    staleTime: 60 * 60_000,
    queryFn: async (): Promise<RecipeFootprintResponse | null> => {
      try {
        const { data } = await api.get<RecipeFootprintResponse>(
          `/ai/recipes/${encodeURIComponent(slug ?? '')}/footprint`
        );
        return data;
      } catch (err) {
        const status = (err as { response?: { status?: number } }).response?.status;
        if (status === 404) return null;
        throw err;
      }
    },
  });
}

/** One ingredient as written in the recipe (amount for the full recipe). */
export interface PlannedMealIngredient {
  name: string;
  quantity?: number;
  unit?: string;
}

/** One planned meal, reduced to what footprint scoring needs. */
export interface PlannedMealFootprintInput {
  day: string;
  recipeId: string;
  title: string;
  ingredients: PlannedMealIngredient[];
  /** Servings the recipe as written makes. */
  servings: number;
  /** Servings being cooked; amounts scale by portions/servings. */
  portions: number;
}

export interface PlanSustainability {
  summary: SustainabilitySummary;
  days: { day: string; co2_kg: number; cost_usd: number }[];
}

/** Identity of one scored variant: same recipe at other portions differs. */
function footprintVariantKey(m: PlannedMealFootprintInput): string {
  const ingredients = m.ingredients
    .map((i) => `${i.name}=${i.quantity ?? ''}${i.unit ?? ''}`)
    .join(',');
  return `${m.recipeId}:${m.portions}/${m.servings}:${ingredients}`;
}

/**
 * Sustainability for the meals currently in the plan (saved, manual,
 * generated, or guest-local). Library recipes mostly aren't in the AI
 * dataset, so each unique recipe-at-its-portions variant is scored from
 * its actual ingredient quantities in batch requests (the endpoint caps
 * a batch at 21, so larger plans chunk); repeats in the week count per
 * occurrence. Cached by the variant signature, so reordering slots
 * doesn't refetch, but changing portions or quantities does.
 */
export function usePlanSustainability(meals: PlannedMealFootprintInput[]) {
  const unique = new Map<string, PlannedMealFootprintInput>();
  for (const m of meals) {
    if (m.ingredients.length === 0) continue;
    const key = footprintVariantKey(m);
    if (!unique.has(key)) unique.set(key, m);
  }
  const uniqueList = [...unique.entries()];
  const signature = uniqueList.map(([key]) => key).sort().join('|');

  return useQuery({
    queryKey: ['ai', 'plan-footprint', signature],
    enabled: uniqueList.length > 0,
    // One retry: the free-tier AI service may be waking up; a second
    // failure shows the panel's plain unavailable message + Retry.
    retry: 1,
    retryDelay: 3000,
    staleTime: 60 * 60_000,
    queryFn: async (): Promise<PlanSustainability | null> => {
      const byVariant = new Map<string, RecipeFootprintResponse>();
      for (let i = 0; i < uniqueList.length; i += 21) {
        const chunk = uniqueList.slice(i, i + 21);
        const { data } = await api.post<{ footprints: RecipeFootprintResponse[] }>(
          '/ai/recipes/footprint/batch',
          {
            recipes: chunk.map(([, m]) => ({
              recipe_id: m.recipeId,
              title: m.title,
              ingredients: m.ingredients,
              servings: m.servings,
              portions: m.portions,
            })),
          },
          { timeout: 35_000 }
        );
        // The service scores in request order; variants of one recipe
        // share a recipe_id, so pair by position, not by id.
        chunk.forEach(([key], index) => {
          const footprint = data.footprints[index];
          if (footprint) byVariant.set(key, footprint);
        });
      }
      const scored = meals.flatMap((m) => {
        const footprint = byVariant.get(footprintVariantKey(m));
        return footprint ? [{ meal: m, footprint }] : [];
      });
      if (scored.length === 0) return null;

      const dayTotals = new Map<string, { co2_kg: number; cost_usd: number }>();
      let co2 = 0;
      let cost = 0;
      let ecoWeighted = 0;
      let portionsTotal = 0;
      let ingredientCount = 0;
      let fallbackCount = 0;
      let matchedCount = 0;
      let knownQuantityCount = 0;
      let densityCount = 0;
      let countsKnown = true;
      let qualityKnown = true;
      for (const { meal, footprint: f } of scored) {
        co2 += f.co2_kg;
        cost += f.cost_usd;
        // Eco score is per portion; weight by servings cooked so a
        // double-portion meal counts twice, like its CO2 does.
        ecoWeighted += f.eco_score * meal.portions;
        portionsTotal += meal.portions;
        if (f.ingredient_count == null || f.fallback_ingredient_count == null) {
          countsKnown = false;
        } else {
          ingredientCount += f.ingredient_count;
          fallbackCount += f.fallback_ingredient_count;
        }
        // Matched/known split is newer; an older service response
        // still gets its fallback counts shown, just without these.
        if (
          f.matched_ingredient_count == null ||
          f.known_quantity_count == null ||
          f.density_estimated_count == null
        ) {
          qualityKnown = false;
        } else {
          matchedCount += f.matched_ingredient_count;
          knownQuantityCount += f.known_quantity_count;
          densityCount += f.density_estimated_count;
        }
        const day = dayTotals.get(meal.day) ?? { co2_kg: 0, cost_usd: 0 };
        day.co2_kg += f.co2_kg;
        day.cost_usd += f.cost_usd;
        dayTotals.set(meal.day, day);
      }
      return {
        summary: {
          co2_kg: co2,
          cost_usd: cost,
          eco_score: portionsTotal > 0 ? ecoWeighted / portionsTotal : 0,
          meals: scored.length,
          ...(countsKnown
            ? {
                ingredient_count: ingredientCount,
                fallback_ingredient_count: fallbackCount,
              }
            : {}),
          ...(countsKnown && qualityKnown
            ? {
                matched_ingredient_count: matchedCount,
                matched_percent:
                  ingredientCount > 0
                    ? Math.round((1000 * matchedCount) / ingredientCount) / 10
                    : 0,
                known_quantity_count: knownQuantityCount,
                estimated_quantity_count: fallbackCount,
                density_estimated_count: densityCount,
              }
            : {}),
        },
        days: [...dayTotals.entries()].map(([day, totals]) => ({ day, ...totals })),
      };
    },
  });
}

// ---------------------------------------------------------------------------
// Collaborative-filtering interaction signal
// ---------------------------------------------------------------------------

export interface InteractionRecordResponse {
  success: boolean;
  pairs: number;
}

export function useRecordInteractions() {
  return useMutation({
    mutationFn: async (recipeIds: string[]): Promise<InteractionRecordResponse> => {
      const { data } = await api.post<InteractionRecordResponse>(
        '/ai/interactions/record',
        { recipe_ids: recipeIds }
      );
      return data;
    },
  });
}
