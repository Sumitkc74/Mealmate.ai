"""Pydantic schemas for request/response validation."""

from typing import Any, Literal

from pydantic import BaseModel, Field


Strategy = Literal["tfidf", "lsa", "collab", "hybrid"]
PlannerObjective = Literal["balanced", "eco", "budget", "pantry"]


class HealthResponse(BaseModel):
    success: bool = True
    service: str = "mealmate-ai-service"
    version: str = "0.3.0"
    env: str
    model_loaded: bool
    # Gemini configured/connectivity/generation-verified state
    # (app.gemini.health_state). Reading it makes no provider call,
    # so health checks never spend quota. Empty only if a caller
    # constructs the response without it.
    gemini: dict[str, Any] = Field(default_factory=dict)


class RecommendRecipeInput(BaseModel):
    """A caller-supplied (database) recipe for the recommend contract.

    The Node server sends its Mongo library recipes so recommendations can
    be constrained to / exclude recipes that actually exist there. These
    fields must be declared: pydantic drops undeclared fields, which
    silently broke the database-scope and exclude behaviour.
    """

    id: str = Field(..., min_length=1, max_length=200)
    title: str = Field(default="", max_length=300)
    cuisine: str = Field(default="", max_length=100)
    ingredients: list[str] = Field(default_factory=list, max_length=100)
    tags: list[str] = Field(default_factory=list, max_length=50)
    instructions: list[str] = Field(default_factory=list, max_length=100)
    prep_time: int | None = Field(default=None, ge=0, le=1440)
    cook_time: int | None = Field(default=None, ge=0, le=1440)


class RecommendRequest(BaseModel):
    ingredients: list[str] = Field(
        default_factory=list, description="Ingredients available in the user's pantry."
    )
    dietary_preferences: list[str] = Field(default_factory=list)
    allergies: list[str] = Field(
        default_factory=list,
        description="Recipes containing any allergen (whole-word match) will be excluded.",
    )
    top_k: int = Field(default=5, ge=1, le=50)
    strategy: Strategy = Field(
        default="hybrid",
        description=(
            "Ranking strategy: 'tfidf' (lexical), 'lsa' (semantic latent space), "
            "'collab' (item-item collaborative), or 'hybrid' (weighted ensemble)."
        ),
    )
    liked_recipe_ids: list[str] = Field(
        default_factory=list,
        description=(
            "Recipes the user has previously planned or favourited. Used by the "
            "collaborative-filter and hybrid strategies to personalise ranking."
        ),
    )
    recipes: list[RecommendRecipeInput] | None = Field(
        default=None,
        description=(
            "Caller-supplied database recipes. When present they are upserted "
            "into the corpus and results are constrained to these ids."
        ),
    )
    exclude_recipe_ids: list[str] | None = Field(
        default=None,
        description="Recipe ids to exclude from results (e.g. already in the database).",
    )


class SignalContribution(BaseModel):
    """Per-strategy score contribution to a hybrid recommendation."""

    name: str
    score: float
    weight: float


class RecommendedRecipe(BaseModel):
    recipe_id: str
    title: str
    score: float
    # Relevance (how well the recipe matches the request) and
    # availability (share of its ingredients already in the pantry)
    # are different questions, so they are reported separately instead
    # of one blended percent. Either is None when it was not computed
    # (e.g. availability for a search with no pantry context).
    relevance_score: float | None = None
    availability_score: float | None = None
    matched_ingredients: list[str] = Field(default_factory=list)
    missing_ingredients: list[str] = Field(default_factory=list)
    reason: str = ""
    signals: list[SignalContribution] = Field(default_factory=list)


class RecommendResponse(BaseModel):
    success: bool = True
    count: int
    strategy: Strategy = "hybrid"
    results: list[RecommendedRecipe]


class SimilarRequest(BaseModel):
    top_k: int = Field(default=5, ge=1, le=20)
    allergies: list[str] = Field(default_factory=list)
    dietary_preferences: list[str] = Field(
        default_factory=list,
        description="Hard diets (vegan, vegetarian, pescatarian, gluten-free, dairy-free) exclude conflicting recipes.",
    )
    strategy: Strategy = Field(
        default="tfidf",
        description="Vector space to use for similarity (tfidf, lsa, collab, hybrid).",
    )


class SimilarResponse(BaseModel):
    success: bool = True
    recipe_id: str
    count: int
    strategy: Strategy = "tfidf"
    results: list[RecommendedRecipe]


class SemanticSearchRequest(BaseModel):
    """Free-text recipe search, e.g. "spicy noodle soup" or "creamy pasta".

    Ranking is hybrid reciprocal-rank fusion (k=60) of a keyword
    ranking and a semantic ranking (lexical TF-IDF blended with
    semantic LSA) over the same corpus the recommender uses, so
    wording that shares meaning (not just exact words) with a recipe
    can still surface it, and exact word matches are not diluted.
    """

    query: str = Field(..., min_length=1, max_length=200)
    top_k: int = Field(default=10, ge=1, le=50)
    allergies: list[str] = Field(
        default_factory=list,
        description="Recipes containing any allergen (whole-word match) will be excluded.",
    )
    dietary_preferences: list[str] = Field(
        default_factory=list,
        description="Hard diets (vegan, vegetarian, pescatarian, gluten-free, dairy-free) exclude conflicting recipes; other preferences do not filter search.",
    )
    recipes: list[RecommendRecipeInput] | None = Field(
        default=None,
        description=(
            "Caller-supplied database recipes. When present they are upserted "
            "into the corpus and results are constrained to these ids."
        ),
    )


class SemanticSearchResponse(BaseModel):
    success: bool = True
    count: int
    query: str
    results: list[RecommendedRecipe]


class MealPlanRequest(BaseModel):
    ingredients: list[str] = Field(default_factory=list)
    dietary_preferences: list[str] = Field(default_factory=list)
    allergies: list[str] = Field(default_factory=list)
    use_llm: bool = Field(
        default=False,
        description=(
            "If true and GEMINI_API_KEY is configured, use the LLM strategy; "
            "otherwise falls back to the heuristic."
        ),
    )
    objective: PlannerObjective = Field(
        default="balanced",
        description=(
            "Multi-objective weighting preset: 'balanced' (default), 'eco' "
            "(minimise CO2 emissions), 'budget' (minimise cost), 'pantry' "
            "(maximise pantry utilisation)."
        ),
    )
    duration_days: int = Field(
        default=7, ge=1, le=7,
        description="How many consecutive days to generate (1-7, max one week).",
    )
    start_date: str | None = Field(
        default=None,
        description="ISO date (YYYY-MM-DD) of the first generated day.",
    )
    include_snacks: bool = Field(
        default=False,
        description="Opt-in: add a light snack per day. Default off.",
    )
    include_drinks: bool = Field(
        default=False,
        description="Opt-in: add a drink per day, placed in the dinner box. Default off.",
    )
    weights: dict[str, float] | None = Field(
        default=None,
        description=(
            "Optional manual override of multi-objective weights. Recognised keys: "
            "similarity, eco, cost, pantry, variety. Values must be non-negative."
        ),
    )


class MealPlanSlot(BaseModel):
    slot: str
    recipe_id: str
    title: str
    tags: list[str] = Field(default_factory=list)
    co2_kg: float | None = None
    cost_usd: float | None = None
    eco_score: float | None = None


class MealPlanDay(BaseModel):
    day: str
    date: str | None = None
    meals: list[MealPlanSlot]
    co2_kg: float | None = None
    cost_usd: float | None = None


class SustainabilitySummary(BaseModel):
    co2_kg: float
    cost_usd: float
    eco_score: float
    meals: int


class MealPlanResponse(BaseModel):
    success: bool = True
    strategy: Literal["heuristic", "llm"] = Field(
        description="Which generator produced the plan."
    )
    objective: PlannerObjective = "balanced"
    weights: dict[str, float] = Field(default_factory=dict)
    days: list[MealPlanDay]
    sustainability: SustainabilitySummary | None = None


# ---------------------------------------------------------------------------
# Cooking-assistant chat
# ---------------------------------------------------------------------------


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(..., min_length=1, max_length=4000)


class ChatRequest(BaseModel):
    """A turn-based cooking-assistant request.

    The full prior conversation is sent on every call (the AI service is
    stateless). Optional context blocks let the client steer answers.
    """

    messages: list[ChatMessage] = Field(..., min_length=1, max_length=20)
    pantry: list[str] = Field(default_factory=list)
    dietary_preferences: list[str] = Field(default_factory=list)
    allergies: list[str] = Field(default_factory=list)
    recipe_context: str | None = Field(
        default=None,
        max_length=4000,
        description="Optional recipe text to ground answers (e.g. when chatting from a recipe page).",
    )


class ChatSuggestion(BaseModel):
    label: str
    prompt: str


# Days of week + meal slot literals — must match the Node server's MealPlan
# model so the server can apply actions without re-mapping strings.
DayOfWeek = Literal[
    "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"
]
# Each slot is a box of up to 6 recipes on the server; an action adds
# one recipe to the named box.
MealSlot = Literal["breakfast", "lunch", "dinner", "drinks", "snacks"]


class AddToPlanAction(BaseModel):
    """The assistant wants to place a recipe in the user's weekly plan."""

    type: Literal["add_to_plan"] = "add_to_plan"
    recipe_query: str = Field(
        ...,
        min_length=1,
        max_length=120,
        description="Free-text recipe name the user asked for. The server fuzzy-matches against the recipe DB.",
    )
    day: DayOfWeek
    slot: MealSlot
    week_offset: int = Field(
        default=0,
        ge=0,
        le=8,
        description="0 = current week (Mon-Sun), 1 = next week, etc.",
    )
    target_date: str | None = Field(
        default=None,
        pattern=r"^\d{4}-\d{2}-\d{2}$",
        description=(
            "Optional ISO date (YYYY-MM-DD) when the user named an explicit "
            "calendar date (e.g. 'june 4', '5/30', '2026-06-04'). When "
            "present, the server derives the correct (day, week_offset) from "
            "this date and ignores the fields above \u2014 this prevents off-by-one-week "
            "errors when 'this Thursday' vs 'next Thursday' is ambiguous."
        ),
    )


# Discriminated union — new action types can be added here without breaking
# existing clients (they'll see them as unknown and ignore).
ChatAction = AddToPlanAction


class ChatResponse(BaseModel):
    success: bool = True
    reply: str
    strategy: Literal["llm", "fallback"]
    suggestions: list[ChatSuggestion] = Field(default_factory=list)
    actions: list[ChatAction] = Field(
        default_factory=list,
        description=(
            "Structured side-effects the assistant wants to perform. The Node "
            "server interprets and applies them, then returns `applied_actions`."
        ),
    )


# ---------------------------------------------------------------------------
# AI recipe generator (used as a fallback when the user asks to add a dish
# that doesn't exist in the library yet)
# ---------------------------------------------------------------------------


class GenerateRecipeRequest(BaseModel):
    query: str = Field(
        ..., min_length=2, max_length=120,
        description="Dish name (and optional qualifiers like 'spicy', 'vegetarian').",
    )
    dietary_preferences: list[str] = Field(default_factory=list)
    allergies: list[str] = Field(default_factory=list)


class GeneratedIngredient(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    quantity: float | None = Field(default=None, ge=0)
    unit: str | None = Field(default=None, max_length=20)


class GeneratedNutrition(BaseModel):
    calories: float | None = Field(default=None, ge=0)
    protein: float | None = Field(default=None, ge=0)
    carbs: float | None = Field(default=None, ge=0)
    fat: float | None = Field(default=None, ge=0)
    fiber: float | None = Field(default=None, ge=0)
    sugar: float | None = Field(default=None, ge=0)
    sodium: float | None = Field(default=None, ge=0)


class ImageCredit(BaseModel):
    title: str | None = Field(default=None, max_length=300)
    creator: str | None = Field(default=None, max_length=300)
    license: str | None = Field(default=None, max_length=100)
    license_url: str | None = Field(default=None, max_length=1000)
    source_url: str | None = Field(default=None, max_length=1000)


class GeneratedRecipe(BaseModel):
    title: str = Field(..., min_length=2, max_length=200)
    description: str = Field(default="", max_length=2000)
    cuisine: str | None = Field(default=None, max_length=50)
    tags: list[str] = Field(default_factory=list, max_length=20)
    ingredients: list[GeneratedIngredient] = Field(..., min_length=1, max_length=40)
    instructions: list[str] = Field(..., min_length=1, max_length=30)
    prep_time: int = Field(..., ge=0, le=600)
    cook_time: int = Field(..., ge=0, le=600)
    servings: int = Field(..., ge=1, le=20)
    nutrition: GeneratedNutrition = Field(default_factory=GeneratedNutrition)
    difficulty: Literal["easy", "medium", "hard"] = "medium"
    image_url: str | None = Field(default=None)
    image_credit: ImageCredit | None = Field(default=None)
    source: str = Field(default="ai-generated", max_length=100)


class GenerateRecipeResponse(BaseModel):
    success: bool
    strategy: Literal["llm", "unavailable"] = "llm"
    recipe: GeneratedRecipe | None = None
    message: str | None = None


# ---------------------------------------------------------------------------
# Smart pantry parser (text + vision)
# ---------------------------------------------------------------------------


class PantryParseRequest(BaseModel):
    text: str = Field(
        ...,
        min_length=1,
        max_length=2000,
        description="Freeform text the user pasted, e.g. 'half a red onion, 2 tomatoes, leftover rice'.",
    )


class ParsedPantryItem(BaseModel):
    ingredient: str
    quantity: str | None = None
    unit: str | None = None
    # Model-reported, uncalibrated confidence (vision only; text parsing
    # leaves it null). It is a review signal, not a probability.
    confidence: float | None = Field(default=None, ge=0, le=1)
    uncertain: bool = False


class PantryParseResponse(BaseModel):
    success: bool = True
    strategy: Literal["llm", "heuristic"]
    items: list[ParsedPantryItem]


class PantryVisionRequest(BaseModel):
    image_base64: str = Field(
        ...,
        min_length=20,
        max_length=10_000_000,
        description="Base64-encoded image (with or without 'data:image/...;base64,' prefix).",
    )
    hint: str | None = Field(
        default=None,
        max_length=500,
        description="Optional free-text hint, e.g. 'this is the bottom shelf of my fridge'.",
    )


class PantryVisionResponse(BaseModel):
    success: bool = True
    available: bool
    items: list[ParsedPantryItem] = Field(default_factory=list)
    message: str | None = None


# ---------------------------------------------------------------------------
# Sustainability
# ---------------------------------------------------------------------------


class IngredientFootprintOut(BaseModel):
    name: str
    category: str
    co2_kg: float
    cost_usd: float
    #: Mass counted after portions/servings scaling, and whether it came
    #: from the recipe's own quantity or an assumed fallback amount.
    mass_kg: float = 0.1
    amount_source: Literal[
        "recipe_quantity",
        "density_estimate",
        "assumed_piece_weight",
        "assumed_100g",
    ] = "assumed_100g"
    #: Whether the ingredient matched the sustainability table (False =
    #: generic pantry-default factor), and the density used to convert
    #: a spoon/cup volume, when applicable.
    matched: bool = False
    density_g_per_ml: float | None = None


class RecipeFootprintResponse(BaseModel):
    success: bool = True
    recipe_id: str
    title: str
    co2_kg: float
    cost_usd: float
    eco_score: float
    categories: list[str]
    breakdown: list[IngredientFootprintOut]
    #: Servings the recipe makes / servings being cooked (portions), and
    #: how many ingredients used an assumed amount instead of the
    #: recipe's quantity, so the UI can label the fallback share.
    servings: float = 1.0
    portions: float = 1.0
    ingredient_count: int = 0
    fallback_ingredient_count: int = 0
    #: Share of ingredients matched to sustainability data, and the
    #: known-quantity (recipe amount, volume via density) versus
    #: assumed-amount split, so the UI can show estimate quality.
    matched_ingredient_count: int = 0
    matched_percent: float = 0.0
    known_quantity_count: int = 0
    estimated_quantity_count: int = 0
    density_estimated_count: int = 0


class FootprintIngredientIn(BaseModel):
    """One ingredient as written in the recipe (amount for the full recipe)."""

    name: str = Field(..., min_length=1, max_length=200)
    quantity: float | None = Field(default=None, gt=0, le=100_000)
    unit: str | None = Field(default=None, max_length=50)


class FootprintRecipeIn(BaseModel):
    """A recipe supplied by the caller (e.g. from the user's saved plan),
    so footprints work for library recipes outside the AI dataset.

    Ingredients may be bare names (legacy callers; scored with the
    labelled 100 g fallback) or objects carrying the recipe's quantity
    and unit. ``servings`` is what the recipe as written makes and
    ``portions`` how many servings are being cooked; amounts scale by
    portions/servings, exactly like grocery amounts. Portions defaults
    to servings (the full recipe as written).
    """

    recipe_id: str = Field(..., min_length=1, max_length=200)
    title: str = Field(default="", max_length=300)
    ingredients: list[str | FootprintIngredientIn] = Field(
        ..., min_length=1, max_length=100
    )
    servings: float | None = Field(default=None, gt=0, le=100)
    portions: float | None = Field(default=None, gt=0, le=100)


class FootprintBatchRequest(BaseModel):
    recipes: list[FootprintRecipeIn] = Field(..., min_length=1, max_length=21)


class FootprintBatchResponse(BaseModel):
    success: bool = True
    footprints: list[RecipeFootprintResponse]


# ---------------------------------------------------------------------------
# Interaction tracking (powers collaborative filter)
# ---------------------------------------------------------------------------


class InteractionRecordRequest(BaseModel):
    recipe_ids: list[str] = Field(
        ...,
        min_length=2,
        max_length=50,
        description=(
            "Recipes that co-occurred in a single user session (e.g. a weekly "
            "meal plan). Pairwise co-occurrence boosts the collab matrix."
        ),
    )


class InteractionRecordResponse(BaseModel):
    success: bool = True
    pairs: int

class RAGSuggestRequest(BaseModel):
    pantry: list[str] = Field(
        ...,
        description="Ingredients available (from manual entry or pantry vision scan)",
        json_schema_extra={"example": ["turkey", "rice", "broccoli", "garlic", "olive oil"]},
    )
    dietary_preferences: list[str] = Field(default_factory=list)
    allergies: list[str] = Field(default_factory=list)
    top_k: int = Field(default=5, ge=1, le=20)


class RAGSuggestResponse(BaseModel):
    success: bool
    suggestion: str
    recipes: list[dict[str, Any]] = Field(default_factory=list)
    method: str
    rag_available: bool

class RAGQueryRequest(BaseModel):
    question: str = Field(..., min_length=1, max_length=500)
    top_k: int = Field(default=5, ge=1, le=10)
    allergies: list[str] = Field(
        default_factory=list,
        description="Recipes containing any of these allergens are excluded from the answer.",
    )

class RAGQueryResponse(BaseModel):
    success: bool
    answer: str
    recipes: list[dict[str, Any]] = Field(default_factory=list)
    method: str
    rag_available: bool

class RAGIndexRecipe(BaseModel):
    id: str
    title: str
    cuisine: str = ""
    ingredients: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    instructions: list[str] = Field(default_factory=list)
    prep_time: int | None = Field(default=None, ge=0, le=1440)
    cook_time: int | None = Field(default=None, ge=0, le=1440)

class RAGIndexRequest(BaseModel):
    recipes: list[RAGIndexRecipe]
    incremental: bool = Field(
        default=True,
        description="When True, skip unchanged recipes and only embed new/modified items.",
    )

class RAGIndexResponse(BaseModel):
    success: bool
    indexed: int


# ---------------------------------------------------------------------------
# Knowledge Graph schemas
# ---------------------------------------------------------------------------


class SubstituteItem(BaseModel):
    target: str
    substitute: str
    ratio: str
    context: str
    notes: str


class SubstitutesResponse(BaseModel):
    success: bool = True
    ingredient: str
    substitutions: list[SubstituteItem] = Field(default_factory=list)


class PairingsResponse(BaseModel):
    success: bool = True
    ingredient: str
    complements: list[str] = Field(default_factory=list)


class KnowledgeGraphSummaryResponse(BaseModel):
    success: bool = True
    node_count: int
    edge_count_substitutions: int
    allergen_classes: int
    sample_ingredients: list[str] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Agentic AI schemas
# ---------------------------------------------------------------------------


class AgentToolTraceOut(BaseModel):
    tool_name: str
    arguments: dict[str, Any] = Field(default_factory=dict)
    output: Any = None
    success: bool = True
    error: str | None = None


class AgentChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=2000)
    history: list[dict[str, str]] = Field(default_factory=list)
    pantry: list[str] = Field(default_factory=list)
    allergies: list[str] = Field(default_factory=list)
    dietary_preferences: list[str] = Field(default_factory=list)


class AgentChatResponse(BaseModel):
    success: bool = True
    reply: str
    tool_traces: list[AgentToolTraceOut] = Field(default_factory=list)
    actions: list[dict[str, Any]] = Field(default_factory=list)
    method: str = "agentic"


# ---------------------------------------------------------------------------
# A/B Experimentation schemas
# ---------------------------------------------------------------------------


class ExperimentVariantOut(BaseModel):
    name: str
    weight: int
    config: dict[str, Any] = Field(default_factory=dict)


class ExperimentOut(BaseModel):
    name: str
    description: str
    active: bool
    variants: list[ExperimentVariantOut] = Field(default_factory=list)


class ExperimentListResponse(BaseModel):
    success: bool = True
    experiments: list[ExperimentOut] = Field(default_factory=list)


class ExperimentConversionRequest(BaseModel):
    experiment: str
    variant: str
    event: str


class ExperimentConversionResponse(BaseModel):
    success: bool = True
    recorded: bool = True


# ---------------------------------------------------------------------------
# Recipe Verification schemas
# ---------------------------------------------------------------------------


class RecipeVerificationIssue(BaseModel):
    severity: Literal["error", "warning", "info"]
    category: Literal["safety", "edibility", "coherence", "instructions", "completeness", "allergen"]
    message: str
    field: str | None = None


class VerifyRecipeRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    cuisine: str | None = Field(default=None, max_length=50)
    ingredients: list[dict[str, Any]] = Field(default_factory=list)
    instructions: list[str] = Field(default_factory=list)
    prep_time: int | None = None
    cook_time: int | None = None
    servings: int | None = None


class VerifyRecipeResponse(BaseModel):
    success: bool = True
    is_valid: bool
    score: int
    verdict: Literal["verified", "needs_review", "rejected"]
    summary: str
    issues: list[RecipeVerificationIssue] = Field(default_factory=list)
    detected_allergens: list[str] = Field(default_factory=list)
    suggestions: list[str] = Field(default_factory=list)
    # True when the LLM check could not run (no key, quota, error, or an
    # unusable reply) and the verdict is deterministic-only. Such a result
    # is capped at "needs_review" — never silently "verified". CamelCase
    # to match the Node server's VerifyRecipeResponse contract.
    aiUnavailable: bool = False


# ---------------------------------------------------------------------------
# Nutrition Estimation schemas
# ---------------------------------------------------------------------------


class EstimateNutritionRequest(BaseModel):
    title: str = ""
    ingredients: list[dict[str, Any]] = Field(default_factory=list)
    servings: int = Field(default=2, ge=1, le=100)


class EstimateNutritionResponse(BaseModel):
    success: bool = True
    calories: float
    protein: float
    carbs: float
    fat: float
    fiber: float | None = None
    sodium: float | None = None
    servings: int = 2

