// Shared types mirroring the server API responses.

export type Role = 'user' | 'admin';

export interface CookingHistoryEntry {
  recipeId: string;
  recipeTitle: string;
  cookedAt: string;
  servingsCooked?: number;
  /** Recipe nutrition per serving when cooked, so cooked totals do
   *  not depend on the recipe still existing or being unchanged. */
  nutritionPerServing?: Nutrition;
  rating?: number;
  notes?: string;
}

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  pantry: PantryItem[];
  cookingHistory?: CookingHistoryEntry[];
  dietaryPreferences: string[];
  allergies: string[];
  /** Saved recipe ids (heart toggle). Absent for older sessions. */
  favoriteRecipes?: string[];
  /** Keys of first-time hints dismissed on this account (see
   * useDismissibleHint). Absent for older sessions. */
  dismissedHints?: string[];
  /** People usually cooked for (1-8). Default servings to cook for a
   *  planned meal with no explicit portions; absent = recipe servings. */
  householdSize?: number;
  createdAt?: string;
  updatedAt?: string;
  /** Optimistic-concurrency version, when the server provides one. */
  version?: number | string;
}

/** A scheduled self-deletion, as GET /auth/me reports it. */
export interface ScheduledDeletion {
  /** ISO date string: when the account is permanently deleted. */
  deleteAt: string;
  /** ISO date string: when the deletion was scheduled. */
  requestedAt: string;
}

/** GET /auth/me response: the profile plus any scheduled deletion. */
export interface MeResponse {
  user: User | null;
  scheduledDeletion: ScheduledDeletion | null;
}

export interface PantryItem {
  ingredient: string;
  quantity?: string;
  unit?: string;
  category?: string;
  addedAt?: string;
  expiresAt?: string;
}

export interface AuthResponse {
  // The JWT is set as an httpOnly cookie by the server and is never exposed
  // to JavaScript; the response carries only the user profile.
  user: User;
}

export interface Ingredient {
  name: string;
  quantity?: number;
  unit?: string;
  notes?: string;
}

export interface Nutrition {
  calories?: number;
  protein?: number;
  carbs?: number;
  fat?: number;
  fiber?: number;
  sugar?: number;
  sodium?: number;
}

export type Difficulty = 'easy' | 'medium' | 'hard';

export interface ImageCredit {
  title?: string;
  creator?: string;
  license?: string;
  licenseUrl?: string;
  sourceUrl?: string;
}

export interface Recipe {
  id: string;
  slug: string;
  title: string;
  description?: string;
  ingredients: Ingredient[];
  instructions: string[];
  prepTime: number;
  cookTime: number;
  totalTime?: number;
  servings: number;
  cuisine?: string;
  tags: string[];
  difficulty: Difficulty;
  nutrition?: Nutrition;
  imageUrl?: string;
  /** Where the photo came from: 'wikimedia' (CC-licensed), 'pollinations'
   *  (AI-generated), or 'user' (pasted by the author). Recorded by the
   *  server at write time, before the image cache rewrites the URL. */
  imageSource?: 'wikimedia' | 'pollinations' | 'user';
  imageCredit?: ImageCredit;
  /** Provenance: 'seed' for bundled recipes, 'user' for ones you authored,
   *  'ai-generated' for recipes drafted by the AI chat / planner picker. */
  source?: string;
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
  archivedAt?: string | null;
  deletionScheduledAt?: string | null;
}

export type DayName =
  | 'Monday'
  | 'Tuesday'
  | 'Wednesday'
  | 'Thursday'
  | 'Friday'
  | 'Saturday'
  | 'Sunday';
export type Slot = 'breakfast' | 'lunch' | 'dinner' | 'drinks' | 'snacks';

/**
 * Explicit servings to cook per planned recipe:
 * portions[slot][recipeId] = whole servings (1–8). Sparse — a missing
 * entry means the default, the recipe's own `servings`, so older
 * plans behave as before. Groceries scale quantities by
 * portions/servings; nutrition (per serving on the recipe) counts
 * per-serving × portions, the household total for servings cooked.
 */
export type MealPlanPortions = Partial<Record<Slot, Record<string, number>>>;

export interface MealPlanDay {
  day: DayName;
  /** Every box holds several recipes (up to 6). Legacy single/null
   * values from old storage or cached plans are normalized to arrays
   * on read — see lib/mealPlanSlots. */
  breakfast: Array<Recipe | string>;
  lunch: Array<Recipe | string>;
  dinner: Array<Recipe | string>;
  drinks: Array<Recipe | string>;
  snacks: Array<Recipe | string>;
  portions?: MealPlanPortions;
}

export interface MealPlan {
  id: string;
  user: string;
  name?: string;
  weekStartDate: string;
  days: MealPlanDay[];
  notes?: string;
  version?: number;
  createdAt?: string;
  updatedAt?: string;
}

export type GroceryCategory =
  | 'produce'
  | 'dairy'
  | 'meat'
  | 'seafood'
  | 'bakery'
  | 'pantry'
  | 'frozen'
  | 'beverages'
  | 'snacks'
  | 'spices'
  | 'other';

export interface GroceryItemSource {
  recipe?: string;
  title: string;
  quantity?: number;
  unit?: string;
}

export interface GroceryItem {
  _id: string;
  ingredient: string;
  quantity?: number;
  unit?: string;
  /** How many portions of this line (recipe planned N times, or manual adds). */
  portions?: number;
  /** Portions the meal plan calls for; regeneration recomputes this. */
  plannedPortions?: number;
  /** Extra portions added by hand; regeneration keeps planned + this. */
  manualExtraPortions?: number;
  /** Per-portion amounts per unit, so portions can scale quantity exactly. */
  portionAmounts?: Array<{ quantity: number; unit?: string }>;
  category: GroceryCategory;
  checked: boolean;
  /** Pantry holds enough — badged, excluded from left-to-buy/select-all. */
  inPantry?: boolean;
  /** Pantry match that is not enough: too little, or only expired stock. */
  pantryStatus?: 'insufficient' | 'expired';
  /** Shared pantry formula percent/credit for this line (transient). */
  pantryPercent?: number;
  pantryCredit?: number;
  sources?: GroceryItemSource[];
}

export interface GroceryList {
  id: string;
  user: string;
  mealPlan: string;
  items: GroceryItem[];
  createdAt?: string;
  updatedAt?: string;
}

export interface WeeklyNutritionDay {
  day: DayName;
  nutrition: Required<Nutrition>;
}

export interface MissingNutritionMeal {
  title: string;
  day: string;
  slot: string;
  missingFields: string[];
}

export interface WeeklyNutrition {
  days: WeeklyNutritionDay[];
  total: Required<Nutrition>;
  /** Per planned day (see plannedDays), not per calendar day. */
  average: Required<Nutrition>;
  plannedDays?: number;
  mealsPlanned?: number;
  /** Total servings to cook across planned meals (portions summed). */
  servingsPlanned?: number;
  mealsMissingNutrition?: number;
  /** Which planned meals are missing which fields; totals may be lower. */
  missingMeals?: MissingNutritionMeal[];
  complete?: boolean;
  /** Unit for every nutrition field (calories kcal, macros g, sodium mg). */
  units?: Record<keyof Nutrition, string>;
}

export interface ApiError {
  message: string;
  details?: unknown;
}
