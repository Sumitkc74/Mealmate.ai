/** Thin axios client for the Python AI microservice. */
import type { Readable } from 'stream';
import axios, { type AxiosInstance, type AxiosRequestConfig } from 'axios';
import { env } from '../config/env';
import { logger } from '../config/logger';

let client: AxiosInstance | undefined;

// ---------------------------------------------------------------------------
// Wake/retry for the sleeping free-tier AI service.
//
// Render answers the first call to a slept service with a fast 503 (or
// drops the connection) while it spins up. Retrying that call once or
// twice with backoff turns a user-visible failure into a slightly slow
// success. Bounds that keep this from hanging the UX or duplicating
// work:
// - only transient failures retry: 503 (waking), 502/504 on read-only
//   calls, and fast network errors. 4xx (including 429 quota and 404
//   "not in dataset") never retry.
// - at most two retries, after 0.8s and 2.5s.
// - an overall deadline (attempt timeout + 15s, capped at 65s) caps
//   the whole sequence; a retry only starts if it can still finish.
//   Ranking calls below carry a tighter explicit total budget instead.
// - a long attempt that already timed out does not retry (the service
//   had its chance); short-timeout calls (footprint, interactions)
//   may, since 4s is not a wake-up allowance.
// ---------------------------------------------------------------------------

export const AI_RETRY_DELAYS_MS = [800, 2500] as const;
const AI_MAX_TOTAL_MS = 65_000;

/**
 * Read-only ranking calls (semantic search, recommend, similar) all
 * degrade to a non-AI fallback instead of erroring, so waiting out a
 * 30s+ cold start buys nothing the fallback cannot cover sooner:
 * - /search falls back to server-side keyword ranking,
 * - /recommend falls back to server-side database pantry ranking,
 * - /similar errors to the client, which shows tag/cuisine matches.
 * Cap one attempt at 10s and the whole retry sequence (backoff
 * included) at ~12s, then let the fallback answer. The total budget
 * matters: a 10s ECONNABORTED is retryable in isolation (<= 10s
 * rule below), and without it the retry would double the wait to
 * ~21s before falling back.
 */
export const AI_RANKING_TIMEOUT_MS = 10_000;
export const AI_RANKING_TOTAL_BUDGET_MS = 12_000;

interface AiRetryConfig {
  __aiRetryCount?: number;
  __aiDeadline?: number;
  /** Explicit cap on attempts + backoff, overriding the default deadline. */
  __aiTotalBudgetMs?: number;
  timeout?: number;
  method?: string;
  url?: string;
}

function rankingConfig(): AxiosRequestConfig & AiRetryConfig {
  return {
    timeout: AI_RANKING_TIMEOUT_MS,
    __aiTotalBudgetMs: AI_RANKING_TOTAL_BUDGET_MS,
  };
}

const READ_ONLY_PATHS = [
  '/recommend',
  '/similar/',
  '/search',
  '/capabilities',
  '/knowledge/',
  '/experiments',
  '/recipes/verify',
  '/recipes/estimate-nutrition',
  '/rag/query',
  '/rag/suggest',
];

export function isRetryableAiError(err: unknown, config?: AiRetryConfig): boolean {
  const e = err as { response?: { status?: number }; code?: string };
  const status = e.response?.status;
  if (status !== undefined) {
    if (status === 503) return true;
    if (status === 502 || status === 504) {
      const method = (config?.method ?? 'get').toLowerCase();
      const url = config?.url ?? '';
      return method === 'get' || READ_ONLY_PATHS.some((p) => url.startsWith(p));
    }
    return false;
  }
  if (
    e.code &&
    ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ERR_NETWORK', 'ETIMEDOUT'].includes(
      e.code
    )
  ) {
    return true;
  }
  // Axios timeout: retry only short-timeout calls, where the attempt
  // was never given a fair wake-up window.
  if (e.code === 'ECONNABORTED') return (config?.timeout ?? 30_000) <= 10_000;
  return false;
}

let sleepImpl: (ms: number) => Promise<void> = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Test hook: replace the backoff sleep so retry tests run instantly. */
export function setAiRetrySleepForTests(fn: ((ms: number) => Promise<void>) | null): void {
  sleepImpl = fn ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
}

function installRetryInterceptor(instance: AxiosInstance): void {
  instance.interceptors.request.use((config) => {
    const cfg = config as typeof config & AiRetryConfig;
    if (cfg.__aiDeadline === undefined) {
      const attemptTimeout = cfg.timeout ?? 30_000;
      const totalBudget =
        cfg.__aiTotalBudgetMs ?? Math.min(AI_MAX_TOTAL_MS, attemptTimeout + 15_000);
      cfg.__aiDeadline = Date.now() + totalBudget;
      cfg.__aiRetryCount = 0;
    }
    return config;
  });
  instance.interceptors.response.use(
    (res) => res,
    async (err: unknown) => {
      const config = (err as { config?: AiRetryConfig & Record<string, unknown> }).config;
      if (!config || !isRetryableAiError(err, config)) throw err;
      const attempt = config.__aiRetryCount ?? 0;
      if (attempt >= AI_RETRY_DELAYS_MS.length) throw err;
      const delay = AI_RETRY_DELAYS_MS[attempt]!;
      const remaining = (config.__aiDeadline ?? 0) - Date.now() - delay;
      // Only retry if the next attempt still has a usable window.
      // For ranking calls this is what stops a 10s timeout from
      // retrying: ~1.2s of the 12s budget would remain after backoff.
      // Fast failures (waking 503) still retry, with the next
      // attempt's timeout clamped to the remaining budget below.
      if (remaining < 2_000) throw err;
      config.__aiRetryCount = attempt + 1;
      config.timeout = Math.min(config.timeout ?? 30_000, remaining);
      logger.warn(
        { attempt: attempt + 1, url: config.url },
        'AI service unavailable (likely waking); retrying'
      );
      await sleepImpl(delay);
      return instance.request(config as never);
    }
  );
}

function getClient(): AxiosInstance {
  if (!client) {
    client = axios.create({
      baseURL: env.AI_SERVICE_URL,
      // Free-tier AI service sleeps when idle and needs 30-60s to wake; a
      // short timeout turns every first call of a session into a failure.
      timeout: 30000,
      headers: {
        'Content-Type': 'application/json',
        // Service-to-service auth: the ai-service requires this shared
        // secret on every route except /health. Sent only when configured
        // (production); local dev runs without it.
        ...(env.AI_SERVICE_KEY ? { 'X-AI-Service-Key': env.AI_SERVICE_KEY } : {}),
      },
    });
    installRetryInterceptor(client);
  }
  return client;
}

export interface SignalContribution {
  name: 'tfidf' | 'lsa' | 'collab';
  score: number;
  weight: number;
}

export type RecommendStrategy = 'tfidf' | 'lsa' | 'collab' | 'hybrid';
export type PlannerObjective = 'balanced' | 'eco' | 'budget' | 'pantry';

export interface RecommendedRecipe {
  recipe_id: string;
  title: string;
  score: number;
  /** Match quality vs pantry coverage — reported separately. */
  relevance_score?: number | null;
  availability_score?: number | null;
  matched_ingredients: string[];
  missing_ingredients?: string[];
  reason: string;
  signals?: SignalContribution[];
}

export interface RecommendResponse {
  success: boolean;
  strategy: RecommendStrategy;
  count: number;
  results: RecommendedRecipe[];
}

export async function getRecommendations(payload: {
  ingredients: string[];
  dietary_preferences?: string[];
  allergies?: string[];
  top_k?: number;
  strategy?: RecommendStrategy;
  liked_recipe_ids?: string[];
  exclude_recipe_ids?: string[];
  recipes?: unknown[];
}): Promise<RecommendResponse> {
  try {
    const { data } = await getClient().post<RecommendResponse>(
      '/recommend',
      payload,
      rankingConfig()
    );
    return data;
  } catch (err) {
    logger.error({ err }, 'AI service recommend call failed');
    throw err;
  }
}

export interface SimilarResponse {
  success: boolean;
  recipe_id: string;
  strategy: RecommendStrategy;
  count: number;
  results: RecommendedRecipe[];
}

export async function getSimilarRecipes(
  recipeId: string,
  topK = 5,
  strategy: RecommendStrategy = 'tfidf',
  constraints: { allergies?: string[]; dietary_preferences?: string[] } = {}
): Promise<SimilarResponse> {
  try {
    const { data } = await getClient().post<SimilarResponse>(
      `/similar/${encodeURIComponent(recipeId)}`,
      { top_k: topK, strategy, ...constraints },
      rankingConfig()
    );
    return data;
  } catch (err) {
    logger.error({ err, recipeId }, 'AI service similar call failed');
    throw err;
  }
}

export interface SemanticSearchResponse {
  success: boolean;
  count: number;
  query: string;
  results: RecommendedRecipe[];
}

/** Meaning-based recipe search (TF-IDF + LSA in the AI service, no LLM). */
export async function searchRecipesByMeaning(payload: {
  query: string;
  top_k?: number;
  allergies?: string[];
  dietary_preferences?: string[];
  recipes?: unknown[];
}): Promise<SemanticSearchResponse> {
  try {
    const { data } = await getClient().post<SemanticSearchResponse>(
      '/search',
      payload,
      rankingConfig()
    );
    return data;
  } catch (err) {
    logger.error({ err }, 'AI service semantic search call failed');
    throw err;
  }
}

export interface MealPlanSlot {
  slot: string;
  recipe_id: string;
  title: string;
  tags: string[];
  co2_kg?: number;
  cost_usd?: number;
  eco_score?: number;
}

export interface MealPlanDay {
  date?: string;
  day: string;
  meals: MealPlanSlot[];
  co2_kg?: number;
  cost_usd?: number;
  /**
   * Slot boxes added by the server when wrapping the AI response:
   * the AI returns at most one meal per slot (plus optional snacks;
   * drinks remap to dinner), grouped into the planner's array shape.
   */
  breakfast?: MealPlanSlot[];
  lunch?: MealPlanSlot[];
  dinner?: MealPlanSlot[];
  drinks?: MealPlanSlot[];
  snacks?: MealPlanSlot[];
}

export interface SustainabilitySummary {
  co2_kg: number;
  cost_usd: number;
  eco_score: number;
  meals: number;
}

export interface MealPlanResponse {
  success: boolean;
  strategy: 'heuristic' | 'llm';
  objective?: PlannerObjective;
  weights?: Record<string, number>;
  days: MealPlanDay[];
  sustainability?: SustainabilitySummary;
}

export async function generateWeekPlan(payload: {
  ingredients: string[];
  dietary_preferences: string[];
  allergies: string[];
  use_llm?: boolean;
  objective?: PlannerObjective;
  weights?: Record<string, number>;
  include_snacks?: boolean;
  include_drinks?: boolean;
  duration_days?: number;
  start_date?: string;
}): Promise<MealPlanResponse> {
  try {
    const { data } = await getClient().post<MealPlanResponse>('/plan/week', payload, {
      // The LLM path can be slow; allow more time when it's enabled.
      timeout: payload.use_llm ? 30_000 : 10_000,
    });
    return data;
  } catch (err) {
    logger.error({ err }, 'AI service plan/week call failed');
    throw err;
  }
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

/** Structured side-effect the AI assistant wants to apply. */
export interface ChatAction {
  type: 'add_to_plan';
  recipe_query: string;
  day: string;
  slot: string;
  week_offset?: number;
}

export interface ChatResponse {
  success: boolean;
  reply: string;
  strategy: 'llm' | 'fallback';
  suggestions: ChatSuggestion[];
  /** Raw actions requested by the model (the server applies these). */
  actions?: ChatAction[];
}

export async function getAssistantReply(payload: {
  messages: ChatMessage[];
  pantry: string[];
  dietary_preferences: string[];
  allergies: string[];
  recipe_context?: string;
}): Promise<ChatResponse> {
  try {
    const { data } = await getClient().post<ChatResponse>('/chat', payload, {
      timeout: 30_000,
    });
    return data;
  } catch (err) {
    logger.error({ err }, 'AI service chat call failed');
    throw err;
  }
}

export async function getAssistantStream(payload: {
  messages: ChatMessage[];
  pantry: string[];
  dietary_preferences: string[];
  allergies: string[];
  recipe_context?: string;
}): Promise<Readable> {
  try {
    const { data } = await getClient().post<Readable>('/chat/stream', payload, {
      responseType: 'stream',
      timeout: 45_000,
    });
    return data;
  } catch (err) {
    logger.error({ err }, 'AI service chat/stream call failed');
    throw err;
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

export async function parsePantryText(text: string): Promise<PantryParseResponse> {
  try {
    const { data } = await getClient().post<PantryParseResponse>(
      '/pantry/parse',
      { text },
      { timeout: 20_000 }
    );
    return data;
  } catch (err) {
    logger.error({ err }, 'AI service pantry/parse call failed');
    throw err;
  }
}

// ---------------------------------------------------------------------------
// LLM recipe generator (used as fallback when the user asks the assistant to
// add a dish that doesn't yet exist in the Recipe collection).
// ---------------------------------------------------------------------------

export interface GeneratedRecipeIngredient {
  name: string;
  quantity?: number | null;
  unit?: string | null;
}

export interface GeneratedRecipeNutrition {
  calories?: number | null;
  protein?: number | null;
  carbs?: number | null;
  fat?: number | null;
  fiber?: number | null;
  sugar?: number | null;
  sodium?: number | null;
}

export interface GeneratedImageCredit {
  title?: string | null;
  creator?: string | null;
  license?: string | null;
  license_url?: string | null;
  source_url?: string | null;
}

export interface GeneratedRecipe {
  title: string;
  description: string;
  cuisine?: string | null;
  tags: string[];
  ingredients: GeneratedRecipeIngredient[];
  instructions: string[];
  prep_time: number;
  cook_time: number;
  servings: number;
  nutrition: GeneratedRecipeNutrition;
  difficulty: 'easy' | 'medium' | 'hard';
  image_url?: string | null;
  image_credit?: GeneratedImageCredit | null;
  source: string;
}

export interface GenerateRecipeResponse {
  success: boolean;
  strategy: 'llm' | 'unavailable';
  recipe?: GeneratedRecipe | null;
  message?: string | null;
}

export async function generateRecipe(payload: {
  query: string;
  dietary_preferences?: string[];
  allergies?: string[];
}): Promise<GenerateRecipeResponse> {
  try {
    const { data } = await getClient().post<GenerateRecipeResponse>(
      '/recipes/generate',
      {
        query: payload.query,
        dietary_preferences: payload.dietary_preferences ?? [],
        allergies: payload.allergies ?? [],
      },
      { timeout: 45_000 } // LLM + Wikipedia image lookup may take a few seconds
    );
    return data;
  } catch (err) {
    logger.error({ err, query: payload.query }, 'AI service recipes/generate call failed');
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Capabilities (used to advertise LLM availability to the client)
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

export async function getCapabilities(): Promise<AiCapabilities> {
  try {
    const { data } = await getClient().get<AiCapabilities>('/capabilities', {
      // Same cold-start allowance as the rest of the AI client: the probe
      // must outlast a sleeping free-tier service waking up.
      timeout: 30000,
    });
    return data;
  } catch (err) {
    logger.warn({ err }, 'AI capabilities probe failed');
    return {
      success: false,
      llm: { provider: null, model: null, available: false },
      features: {
        recommend: false,
        similar: false,
        plan_week: false,
        chat: false,
        pantry_parse: false,
      },
    };
  }
}

// ---------------------------------------------------------------------------
// Vision-based pantry capture
// ---------------------------------------------------------------------------

export interface PantryVisionResponse {
  success: boolean;
  available: boolean;
  items: ParsedPantryItem[];
  message?: string | null;
}

export async function parsePantryImage(payload: {
  image_base64: string;
  hint?: string;
}): Promise<PantryVisionResponse> {
  try {
    const { data } = await getClient().post<PantryVisionResponse>('/pantry/vision', payload, {
      timeout: 30_000,
      maxContentLength: 25 * 1024 * 1024,
    });
    return data;
  } catch (err) {
    logger.error({ err }, 'AI service pantry/vision call failed');
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Sustainability footprint
// ---------------------------------------------------------------------------

export interface IngredientFootprintOut {
  name: string;
  category: string;
  co2_kg: number;
  cost_usd: number;
  /** Mass counted after portions/servings scaling. */
  mass_kg?: number;
  /** Whether the mass came from the recipe quantity or an assumed amount. */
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
  breakdown: IngredientFootprintOut[];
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

export async function getRecipeFootprint(recipeId: string): Promise<RecipeFootprintResponse> {
  try {
    const { data } = await getClient().get<RecipeFootprintResponse>(
      `/recipes/${encodeURIComponent(recipeId)}/footprint`,
      { timeout: 4000 }
    );
    return data;
  } catch (err) {
    logger.error({ err, recipeId }, 'AI service footprint call failed');
    throw err;
  }
}

export interface FootprintIngredientInput {
  name: string;
  quantity?: number;
  unit?: string;
}

export interface FootprintRecipeInput {
  recipe_id: string;
  title: string;
  /** Bare names (legacy) or amounts as written for the full recipe. */
  ingredients: Array<string | FootprintIngredientInput>;
  /** Servings the recipe makes; amounts scale by portions/servings. */
  servings?: number;
  /** Servings being cooked; defaults to servings (full recipe). */
  portions?: number;
}

/**
 * Footprints for caller-supplied recipes (the meals in a saved plan).
 * Library recipes mostly aren't in the AI dataset, so the slug lookup
 * above can't score them; this sends their ingredients instead.
 */
export async function computeRecipeFootprints(
  recipes: FootprintRecipeInput[]
): Promise<{ success: boolean; footprints: RecipeFootprintResponse[] }> {
  try {
    const { data } = await getClient().post<{
      success: boolean;
      footprints: RecipeFootprintResponse[];
    }>('/recipes/footprint/batch', { recipes }, { timeout: 30000 });
    return data;
  } catch (err) {
    logger.error({ err }, 'AI service footprint batch call failed');
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Interaction recording (powers the collaborative model)
// ---------------------------------------------------------------------------

export interface InteractionRecordResponse {
  success: boolean;
  pairs: number;
}

export async function recordInteractions(recipeIds: string[]): Promise<InteractionRecordResponse> {
  try {
    const { data } = await getClient().post<InteractionRecordResponse>(
      '/interactions/record',
      { recipe_ids: recipeIds },
      { timeout: 4000 }
    );
    return data;
  } catch (err) {
    logger.error({ err }, 'AI service interactions/record call failed');
    throw err;
  }
}

// ---------------------------------------------------------------------------
// RAG recipe suggester
// ---------------------------------------------------------------------------

export interface RAGRecipe {
  id: string;
  title: string;
  cuisine: string;
  ingredients: string[];
  tags: string[];
  similarity_score: number;
}

export interface RAGSuggestResponse {
  success: boolean;
  suggestion: string;
  recipes: RAGRecipe[];
  method: string;
  rag_available: boolean;
}

export async function ragSuggest(payload: {
  pantry: string[];
  dietary_preferences?: string[];
  allergies?: string[];
  top_k?: number;
}): Promise<RAGSuggestResponse> {
  try {
    const { data } = await getClient().post<RAGSuggestResponse>(
      '/rag/suggest',
      payload,
      { timeout: 60_000 } // long enough to ride out an AI-service cold start (~45s on the free tier)
    );
    return data;
  } catch (err) {
    logger.error({ err }, 'AI service rag/suggest call failed');
    throw err;
  }
}

// ---------------------------------------------------------------------------
// RAG recipe Q&A
// ---------------------------------------------------------------------------

export interface RAGQueryResponse {
  success: boolean;
  answer: string;
  recipes: RAGRecipe[];
  method: string;
  rag_available: boolean;
}

export async function ragQuery(payload: {
  question: string;
  top_k?: number;
  allergies?: string[];
}): Promise<RAGQueryResponse> {
  try {
    const { data } = await getClient().post<RAGQueryResponse>('/rag/query', payload, {
      timeout: 30_000,
    });
    return data;
  } catch (err) {
    logger.error({ err }, 'AI service rag/query call failed');
    throw err;
  }
}

// ---------------------------------------------------------------------------
// RAG index sync — push MongoDB recipes into ChromaDB
// ---------------------------------------------------------------------------

export interface RAGIndexResponse {
  success: boolean;
  indexed: number;
}

export async function ragIndex(
  recipes: {
    id: string;
    title: string;
    cuisine?: string;
    ingredients: string[];
    tags: string[];
    instructions?: string[];
  }[],
  incremental = true
): Promise<RAGIndexResponse> {
  try {
    const { data } = await getClient().post<RAGIndexResponse>(
      '/rag/index',
      { recipes, incremental },
      { timeout: 60_000 }
    );
    return data;
  } catch (err) {
    logger.error({ err }, 'AI service rag/index call failed');
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Culinary Knowledge Graph
// ---------------------------------------------------------------------------

export interface SubstitutionItem {
  target: string;
  substitute: string;
  ratio: string;
  context: string;
  notes: string;
}

export interface SubstitutesResponse {
  success: boolean;
  ingredient: string;
  substitutions: SubstitutionItem[];
}

export async function getKnowledgeSubstitutes(
  ingredient: string,
  context?: string,
  constraints?: { allergies?: string[]; dietaryPreferences?: string[] }
): Promise<SubstitutesResponse> {
  try {
    const { data } = await getClient().get<SubstitutesResponse>('/knowledge/substitutes', {
      params: {
        ingredient,
        context,
        // Comma-separated, matching the AI service's query contract, so
        // it screens substitutes before they reach the server filter.
        ...(constraints?.allergies?.length
          ? { allergies: constraints.allergies.join(',') }
          : {}),
        ...(constraints?.dietaryPreferences?.length
          ? { dietary_preferences: constraints.dietaryPreferences.join(',') }
          : {}),
      },
    });
    return data;
  } catch (err) {
    logger.error({ err, ingredient }, 'AI service knowledge/substitutes call failed');
    throw err;
  }
}

export interface PairingsResponse {
  success: boolean;
  ingredient: string;
  complements: string[];
}

export async function getKnowledgePairings(ingredient: string): Promise<PairingsResponse> {
  try {
    const { data } = await getClient().get<PairingsResponse>('/knowledge/pairings', {
      params: { ingredient },
    });
    return data;
  } catch (err) {
    logger.error({ err, ingredient }, 'AI service knowledge/pairings call failed');
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Agentic AI Tool Execution
// ---------------------------------------------------------------------------

export interface AgentToolTrace {
  tool_name: string;
  arguments: Record<string, unknown>;
  output: unknown;
  success: boolean;
  error?: string | null;
}

export interface AgentChatResponse {
  success: boolean;
  reply: string;
  tool_traces: AgentToolTrace[];
  actions: Record<string, unknown>[];
  method: string;
}

export async function agentChat(payload: {
  message: string;
  history?: { role: string; content: string }[];
  pantry?: string[];
  allergies?: string[];
  dietary_preferences?: string[];
}): Promise<AgentChatResponse> {
  try {
    const { data } = await getClient().post<AgentChatResponse>('/agent/chat', payload, {
      timeout: 30_000,
    });
    return data;
  } catch (err) {
    logger.error({ err }, 'AI service agent/chat call failed');
    throw err;
  }
}

// ---------------------------------------------------------------------------
// A/B Experimentation
// ---------------------------------------------------------------------------

export interface ExperimentVariant {
  name: string;
  weight: number;
  config: Record<string, unknown>;
}

export interface ExperimentItem {
  name: string;
  description: string;
  active: boolean;
  variants: ExperimentVariant[];
}

export interface ExperimentListResponse {
  success: boolean;
  experiments: ExperimentItem[];
}

export async function listExperiments(): Promise<ExperimentListResponse> {
  try {
    const { data } = await getClient().get<ExperimentListResponse>('/experiments');
    return data;
  } catch (err) {
    logger.error({ err }, 'AI service experiments list call failed');
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Recipe Verification & Safety Guardrail
// ---------------------------------------------------------------------------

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
  /** True when the AI check could not run and the result is a deterministic-only fallback. */
  aiUnavailable?: boolean;
}

export async function verifyRecipeWithAiService(
  payload: VerifyRecipeInput
): Promise<VerifyRecipeResponse> {
  try {
    const { data } = await getClient().post<VerifyRecipeResponse>('/recipes/verify', {
      title: payload.title,
      description: payload.description,
      cuisine: payload.cuisine,
      ingredients: payload.ingredients,
      instructions: payload.instructions,
      prep_time: payload.prepTime,
      cook_time: payload.cookTime,
      servings: payload.servings,
    });
    return data;
  } catch (err) {
    logger.warn({ err }, 'AI service verify call failed, using deterministic fallback');
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Nutrition Estimation
// ---------------------------------------------------------------------------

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

export async function estimateRecipeNutritionWithAiService(
  payload: EstimateNutritionInput
): Promise<EstimateNutritionResponse> {
  try {
    const { data } = await getClient().post<EstimateNutritionResponse>(
      '/recipes/estimate-nutrition',
      payload
    );
    return data;
  } catch (err) {
    logger.warn({ err }, 'AI service estimate nutrition call failed');
    throw err;
  }
}
