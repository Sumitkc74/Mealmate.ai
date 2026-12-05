import type {
  GroceryCategory,
  GroceryItem,
  MealPlan,
  Nutrition,
  PantryItem,
  Recipe,
  WeeklyNutrition,
} from '@/types';
import { newGuestId } from '@/stores/guestStore';
import { findAllergyConflict, type AllergyConflict } from '@/lib/allergens';
import { DAYS_OF_WEEK } from '@/lib/week';

/**
 * Client-side mirrors of the server's grocery aggregation and weekly
 * nutrition math, for guest meal plans. Guest plans never reach the
 * server, so these run entirely in the browser.
 */

const VOLUME_TO_ML: Record<string, number> = {
  ml: 1,
  l: 1000,
  liter: 1000,
  litre: 1000,
  cup: 240,
  cups: 240,
  tbsp: 15,
  tablespoon: 15,
  tsp: 5,
  teaspoon: 5,
};

const WEIGHT_TO_G: Record<string, number> = {
  g: 1,
  gram: 1,
  grams: 1,
  kg: 1000,
  kilogram: 1000,
  oz: 28.3495,
  ounce: 28.3495,
  lb: 453.592,
  pound: 453.592,
};

const CATEGORY_KEYWORDS: Array<{ category: GroceryCategory; words: string[] }> = [
  { category: 'produce', words: ['tomato', 'onion', 'garlic', 'lettuce', 'spinach', 'carrot', 'pepper', 'cucumber', 'apple', 'banana', 'lemon', 'lime', 'broccoli', 'potato', 'celery', 'mushroom', 'avocado', 'kale', 'cilantro', 'parsley', 'basil'] },
  { category: 'dairy', words: ['milk', 'cheese', 'butter', 'yogurt', 'cream', 'mozzarella', 'parmesan', 'feta', 'cheddar', 'sour cream'] },
  { category: 'meat', words: ['chicken', 'beef', 'pork', 'lamb', 'bacon', 'sausage', 'turkey', 'ham', 'steak', 'ground beef'] },
  { category: 'seafood', words: ['salmon', 'tuna', 'shrimp', 'fish', 'cod', 'tilapia', 'crab', 'lobster'] },
  { category: 'bakery', words: ['bread', 'tortilla', 'bagel', 'bun', 'baguette', 'pita', 'naan'] },
  { category: 'pantry', words: ['flour', 'sugar', 'salt', 'rice', 'pasta', 'oil', 'vinegar', 'soy sauce', 'broth', 'bean', 'lentil', 'oats', 'cereal', 'honey', 'syrup', 'spaghetti', 'noodle'] },
  { category: 'frozen', words: ['frozen', 'ice cream', 'pizza'] },
  { category: 'beverages', words: ['water', 'juice', 'coffee', 'tea', 'wine', 'beer', 'soda'] },
  { category: 'snacks', words: ['chips', 'cracker', 'cookie', 'nut', 'almond', 'cashew', 'peanut'] },
  { category: 'spices', words: ['pepper', 'cumin', 'paprika', 'oregano', 'thyme', 'cinnamon', 'turmeric', 'coriander', 'chili', 'cayenne', 'nutmeg', 'rosemary'] },
];

// Mirror of the server groceryAggregator canonicalization — keep in sync.
/**
 * Prep/descriptor words that don't change what you buy. Stripped for
 * matching (and display) so "fresh chopped cilantro" and "cilantro" are
 * one grocery line. Deliberately NOT stripped: cooked, dried, frozen,
 * ground, colors (red onion ≠ onion) — those are different purchases.
 */
const DESCRIPTOR_WORDS = new Set([
  'fresh', 'chopped', 'diced', 'minced', 'sliced', 'grated', 'peeled',
  'boneless', 'skinless', 'large', 'medium', 'small', 'ripe', 'organic',
  'raw', 'finely', 'roughly', 'thinly', 'coarsely', 'extra', 'virgin',
  'granulated',
]);

/** Words whose trailing "s" is not a plural. */
const SINGULAR_EXCEPTIONS = new Set([
  'hummus', 'asparagus', 'couscous', 'oats', 'molasses', 'swiss',
]);

function singularize(word: string): string {
  if (word === 'leaves') return 'leaf';
  if (SINGULAR_EXCEPTIONS.has(word) || word.length <= 2) return word;
  if (word.endsWith('ies') && word.length > 3) return `${word.slice(0, -3)}y`;
  if (word.endsWith('oes')) return word.slice(0, -2);
  if (/(?:ses|xes|zes|ches|shes)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('s') && !/(?:ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

/**
 * Explicit same-food aliases (canonical form on the right). Kept small
 * and conservative: never merge distinct foods (onion vs green onion,
 * milk vs coconut milk, flour vs almond flour stay separate).
 * "chicken breast" merges into "chicken" per user request that the same
 * food appear once; the source recipe chips still show where it's used.
 * "coriander" alone (the seed spice) is NOT aliased to cilantro.
 */
const INGREDIENT_ALIASES: Record<string, string> = {
  'chicken breast': 'chicken',
  scallion: 'green onion',
  'spring onion': 'green onion',
  'coriander leaf': 'cilantro',
  'garlic clove': 'garlic',
  'all purpose flour': 'flour',
  'plain flour': 'flour',
  'kosher salt': 'salt',
  'sea salt': 'salt',
  'table salt': 'salt',
};

/**
 * Canonical ingredient name for grocery matching/display: lowercase,
 * parentheticals and punctuation removed, descriptor words stripped,
 * simple plurals singularized, known aliases folded.
 */
export function canonicalIngredientName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const words = cleaned
    .split(' ')
    .filter((w) => !DESCRIPTOR_WORDS.has(w))
    .map(singularize);
  const name = words.join(' ').trim() || cleaned;
  return INGREDIENT_ALIASES[name] ?? name;
}

export function categorizeIngredient(ingredient: string): GroceryCategory {
  const name = ingredient.toLowerCase();
  for (const { category, words } of CATEGORY_KEYWORDS) {
    if (words.some((w) => name.includes(w))) return category;
  }
  return 'other';
}

function normalizeUnit(
  qty: number | undefined,
  unit: string | undefined
): { quantity: number; unit: string } | null {
  if (qty === undefined || qty <= 0) return null;
  const u = (unit ?? '').toLowerCase().trim();
  if (!u) return { quantity: qty, unit: '' };
  const volMul = VOLUME_TO_ML[u];
  if (volMul !== undefined) return { quantity: qty * volMul, unit: 'ml' };
  const wMul = WEIGHT_TO_G[u];
  if (wMul !== undefined) return { quantity: qty * wMul, unit: 'g' };
  return { quantity: qty, unit: u };
}

function recipeFromSlot(value: unknown): Recipe | null {
  if (!value || typeof value === 'string') return null;
  return value as Recipe;
}

/** Collect the recipes assigned across all slots of a plan. */
export function collectPlanRecipes(plan: MealPlan): Recipe[] {
  const recipes: Recipe[] = [];
  for (const day of plan.days) {
    for (const slot of ['breakfast', 'lunch', 'dinner'] as const) {
      const r = recipeFromSlot(day[slot]);
      if (r) recipes.push(r);
    }
  }
  return recipes;
}

/**
 * First allergy conflict for one recipe against the guest's saved
 * allergies, or `null` when the recipe is safe. Uses the same matcher as
 * the signed-in check (`lib/allergens`): group expansion, whole-word
 * matching, and the plant-milk exclusion, so a 'dairy' allergy flags
 * milk/butter but not coconut milk, while a 'soy' allergy still catches
 * soy milk.
 */
export function findGuestRecipeAllergyConflict(
  recipe: Recipe,
  allergies: string[]
): AllergyConflict | null {
  return findAllergyConflict(
    recipe.ingredients.map((i) => i.name),
    allergies
  );
}

/**
 * Exclude every recipe that conflicts with the guest's saved allergies.
 * Guests build their plan by hand (no AI week generation), so this is
 * the hard-exclusion filter for a candidate recipe list: conflicting
 * recipes never reach the plan, safe recipes pass through unchanged.
 * With no allergies saved, the list is returned as-is.
 */
export function filterSafeGuestRecipes(recipes: Recipe[], allergies: string[]): Recipe[] {
  if (!allergies?.length) return recipes;
  return recipes.filter((r) => findGuestRecipeAllergyConflict(r, allergies) === null);
}

/**
 * Aggregate a plan's recipe ingredients into deduplicated grocery items,
 * marking anything already in the pantry (never dropping it, so a
 * recipe can't silently vanish). Mirrors the server's
 * aggregateGroceryItems: same canonical names, unit normalisation and
 * category keywords. Ingredients stay SEPARATE per recipe (chicken for
 * Thukpa vs chicken for Momo); duplicates merge only within the same
 * recipe, including incompatible units there.
 */
export function aggregateGuestGrocery(
  plan: MealPlan,
  pantry: PantryItem[]
): GroceryItem[] {
  const pantrySet = new Set(pantry.map((p) => canonicalIngredientName(p.ingredient)));
  const bucket = new Map<
    string,
    { item: GroceryItem; amounts: Map<string, number>; instances: Set<number> }
  >();

  collectPlanRecipes(plan).forEach((recipe, recipeIndex) => {
    const recipeTitle = (recipe.title ?? '').trim();
    for (const ing of recipe.ingredients) {
      const name = canonicalIngredientName(ing.name);
      if (!name) continue;
      const inPantry = pantrySet.has(name);
      const normalized = normalizeUnit(ing.quantity, ing.unit);
      const unitKey = normalized?.unit ?? '';
      const key = `${name}::${recipe.id ?? recipeTitle.toLowerCase()}`;
      let entry = bucket.get(key);
      if (!entry) {
        entry = {
          item: {
            _id: newGuestId(),
            ingredient: name,
            category: categorizeIngredient(name),
            checked: false,
            inPantry,
            sources: [],
          },
          amounts: new Map(),
          instances: new Set(),
        };
        bucket.set(key, entry);
      }
      entry.instances.add(recipeIndex);
      if (normalized) {
        const total = (entry.amounts.get(unitKey) ?? 0) + normalized.quantity;
        entry.amounts.set(unitKey, Math.round(total * 10) / 10);
      }
      if (recipeTitle) {
        entry.item.sources = [
          ...(entry.item.sources ?? []),
          {
            recipe: recipe.id,
            title: recipeTitle,
            quantity: normalized?.quantity,
            unit: unitKey || undefined,
          },
        ];
      }
    }
  });
  return [...bucket.values()].map(({ item, amounts, instances }) => {
    let primary: [string, number] | undefined;
    for (const pair of amounts) {
      if (!primary || pair[1] > primary[1]) primary = pair;
    }
    if (primary) {
      item.quantity = primary[1];
      item.unit = primary[0] || undefined;
    }
    item.portions = Math.max(1, instances.size);
    if (amounts.size > 0) {
      item.portionAmounts = [...amounts.entries()].map(([unit, qty]) => ({
        quantity: qty / item.portions!,
        unit: unit || undefined,
      }));
    }
    return item;
  });
}

/**
 * Carry user state into a regenerated list: items that still exist keep
 * their checked state (matched by canonical name + recipe, so old
 * "onions (Thukpa)" matches new "onion (Thukpa)" but not Momo's), and
 * manual items (no recipe sources) are preserved.
 */
export function mergeRegeneratedGroceryItems(
  fresh: GroceryItem[],
  previousItems: GroceryItem[]
): GroceryItem[] {
  const itemKey = (i: GroceryItem) =>
    `${canonicalIngredientName(i.ingredient)}::${(i.sources?.[0]?.title ?? '').toLowerCase()}`;
  const checkedKeys = new Set(previousItems.filter((i) => i.checked).map(itemKey));
  const prevByKey = new Map(previousItems.map((i) => [itemKey(i), i]));
  const merged = fresh.map((item) => {
    let next = checkedKeys.has(itemKey(item)) ? { ...item, checked: true } : item;
    // Keep extra portions the user added beyond the planned count.
    const prevPortions = prevByKey.get(itemKey(item))?.portions ?? 1;
    if (prevPortions > (next.portions ?? 1)) {
      const primary = [...(next.portionAmounts ?? [])].sort(
        (a, b) => b.quantity - a.quantity
      )[0];
      next = {
        ...next,
        portions: prevPortions,
        quantity: primary ? primary.quantity * prevPortions : next.quantity,
        unit: primary?.unit ?? next.unit,
      };
    }
    return next;
  });
  const seenManual = new Set<string>();
  const manual = previousItems.filter((i) => {
    if (i.sources && i.sources.length > 0) return false;
    const key = itemKey(i);
    if (seenManual.has(key)) return false;
    seenManual.add(key);
    return true;
  });
  return [...merged, ...manual];
}

const EMPTY_NUTRITION: Required<Nutrition> = {
  calories: 0,
  protein: 0,
  carbs: 0,
  fat: 0,
  fiber: 0,
  sugar: 0,
  sodium: 0,
};

/**
 * Weekly nutrition for a guest plan, computed from the stored per-recipe
 * nutrition only (no AI estimate). A recipe's nutrition is per serving;
 * each assigned slot counts once.
 */
export function computeGuestWeeklyNutrition(plan: MealPlan): WeeklyNutrition {
  const days = DAYS_OF_WEEK.map((day) => {
    const dayDoc = plan.days.find((d) => d.day === day);
    const total: Required<Nutrition> = { ...EMPTY_NUTRITION };
    if (dayDoc) {
      for (const slot of ['breakfast', 'lunch', 'dinner'] as const) {
        const r = recipeFromSlot(dayDoc[slot]);
        const n = r?.nutrition;
        if (!n) continue;
        total.calories += n.calories ?? 0;
        total.protein += n.protein ?? 0;
        total.carbs += n.carbs ?? 0;
        total.fat += n.fat ?? 0;
        total.fiber += n.fiber ?? 0;
        total.sugar += n.sugar ?? 0;
        total.sodium += n.sodium ?? 0;
      }
    }
    return { day, nutrition: total };
  });

  const total: Required<Nutrition> = { ...EMPTY_NUTRITION };
  for (const d of days) {
    total.calories += d.nutrition.calories;
    total.protein += d.nutrition.protein;
    total.carbs += d.nutrition.carbs;
    total.fat += d.nutrition.fat;
    total.fiber += d.nutrition.fiber;
    total.sugar += d.nutrition.sugar;
    total.sodium += d.nutrition.sodium;
  }
  const average: Required<Nutrition> = {
    calories: total.calories / 7,
    protein: total.protein / 7,
    carbs: total.carbs / 7,
    fat: total.fat / 7,
    fiber: total.fiber / 7,
    sugar: total.sugar / 7,
    sodium: total.sodium / 7,
  };
  return { days, total, average };
}
