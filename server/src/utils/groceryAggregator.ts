/**
 * Grocery aggregator — merges duplicate ingredients across many recipes
 * into a single shopping list, with simple unit normalization and
 * heuristic category assignment.
 */
import type { IRecipe, IRecipeIngredient } from '../models/Recipe';
import type { IGroceryItem, GroceryCategory } from '../models/GroceryList';
import type { Types } from 'mongoose';

interface RecipeWithServings {
  ingredients: IRecipeIngredient[];
  servings?: number;
  /** Mongo ObjectId of the source recipe — used to attribute grocery items. */
  _id?: Types.ObjectId | string;
  /** Display title of the source recipe — shown beneath each grocery line. */
  title?: string;
}

interface AggregateOptions {
  /** Pantry items to mark as already at home (by ingredient name). */
  pantry?: { ingredient: string }[];
}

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

export function categorize(ingredient: string): GroceryCategory {
  const name = ingredient.toLowerCase();
  for (const { category, words } of CATEGORY_KEYWORDS) {
    if (words.some((w) => name.includes(w))) return category;
  }
  return 'other';
}

interface NormalizedQty {
  quantity: number;
  unit: string;
}

function normalizeUnit(qty: number | undefined, unit: string | undefined): NormalizedQty | null {
  if (qty === undefined || qty <= 0) return null;
  const u = (unit ?? '').toLowerCase().trim();
  if (!u) return { quantity: qty, unit: '' };

  const volMul = VOLUME_TO_ML[u];
  if (volMul !== undefined) return { quantity: qty * volMul, unit: 'ml' };

  const wMul = WEIGHT_TO_G[u];
  if (wMul !== undefined) return { quantity: qty * wMul, unit: 'g' };

  return { quantity: qty, unit: u };
}

/**
 * Aggregate ingredients from multiple recipes into a grocery list.
 * Ingredients stay SEPARATE per recipe (chicken for Thukpa and chicken
 * for Momo are two lines, so each is findable under its recipe when
 * grouping by recipe); duplicates merge only within the same recipe,
 * including incompatible units there (garlic 4 cloves + 1 tsp in one
 * recipe is one line: amounts summed per unit, quantity/unit is the
 * largest unit total, every contribution stays in `sources`).
 */
export function aggregateGroceryItems(
  recipes: RecipeWithServings[],
  options: AggregateOptions = {}
): IGroceryItem[] {
  const bucket = new Map<
    string,
    { item: IGroceryItem; amounts: Map<string, number>; instances: Set<number> }
  >();
  const pantrySet = new Set(
    (options.pantry ?? []).map((p) => canonicalIngredientName(p.ingredient))
  );

  recipes.forEach((recipe, recipeIndex) => {
    const recipeTitle = (recipe.title ?? '').toString().trim();
    const recipeId = recipe._id != null ? recipe._id.toString() : undefined;
    const recipeKey = recipeId ?? (recipeTitle ? recipeTitle.toLowerCase() : `anon-${recipeIndex}`);

    for (const ing of recipe.ingredients) {
      const name = canonicalIngredientName(ing.name);
      if (!name) continue;
      // Already at home: keep the line and mark it. Dropping it made
      // whole recipes silently vanish from the list (e.g. Thukpa
      // ingredients transferred to the pantry earlier).
      const inPantry = pantrySet.has(name);

      const normalized = normalizeUnit(ing.quantity, ing.unit);
      const unitKey = normalized?.unit ?? '';

      // Source contribution for this recipe — only attached when we know
      // which recipe the ingredient came from (callers may pass anonymous
      // recipe-shaped objects in tests).
      const sourceEntry = recipeTitle
        ? {
            recipe: recipeId as unknown as Types.ObjectId | undefined,
            title: recipeTitle,
            quantity: normalized?.quantity,
            unit: unitKey || undefined,
          }
        : null;

      const key = `${name}::${recipeKey}`;
      let entry = bucket.get(key);
      if (!entry) {
        entry = {
          item: {
            ingredient: name,
            category: categorize(name),
            checked: false,
            inPantry,
            sources: undefined,
          },
          amounts: new Map(),
          instances: new Set(),
        };
        bucket.set(key, entry);
      }
      entry.instances.add(recipeIndex);
      if (normalized) {
        entry.amounts.set(unitKey, (entry.amounts.get(unitKey) ?? 0) + normalized.quantity);
      }
      if (sourceEntry) {
        entry.item.sources = entry.item.sources ?? [];
        // Merge contributions from the same recipe in the same unit
        // instead of listing it twice (e.g. lunch and dinner of the same
        // dish). Different units stay separate entries so both amounts
        // remain visible.
        const prior = entry.item.sources.find(
          (s) =>
            s.title.toLowerCase() === sourceEntry.title.toLowerCase() &&
            (s.unit ?? '') === unitKey
        );
        if (prior) {
          if (prior.quantity !== undefined && sourceEntry.quantity !== undefined) {
            prior.quantity += sourceEntry.quantity;
          } else if (prior.quantity === undefined) {
            prior.quantity = sourceEntry.quantity;
          }
        } else {
          entry.item.sources.push(sourceEntry);
        }
      }
    }
  });

  const items = Array.from(bucket.values()).map(({ item, amounts, instances }) => {
    // Primary quantity/unit = the largest per-unit total; the other unit
    // totals remain visible through the source contributions.
    let primary: [string, number] | undefined;
    for (const pair of amounts) {
      if (!primary || pair[1] > primary[1]) primary = pair;
    }
    if (primary) {
      item.quantity = primary[1];
      item.unit = primary[0] || undefined;
    }
    // Portions = how many times the recipe is planned; quantity above is
    // already scaled by that, portionAmounts is the single-portion share.
    item.portions = Math.max(1, instances.size);
    if (amounts.size > 0) {
      item.portionAmounts = [...amounts.entries()].map(([unit, qty]) => ({
        quantity: qty / item.portions!,
        unit: unit || undefined,
      }));
    }
    return item;
  });

  return items.sort((a, b) => {
    if (a.category !== b.category) return a.category.localeCompare(b.category);
    if (a.ingredient !== b.ingredient) return a.ingredient.localeCompare(b.ingredient);
    return (a.sources?.[0]?.title ?? '').localeCompare(b.sources?.[0]?.title ?? '');
  });
}

/** Convenience adapter that accepts populated MealPlan day docs. */
export function collectRecipesFromPlan(
  days: Array<{
    breakfast?: IRecipe | null;
    lunch?: IRecipe | null;
    dinner?: IRecipe | null;
    snacks?: Array<IRecipe | null>;
  }>
): RecipeWithServings[] {
  const out: RecipeWithServings[] = [];
  for (const d of days) {
    if (d.breakfast) out.push(d.breakfast);
    if (d.lunch) out.push(d.lunch);
    if (d.dinner) out.push(d.dinner);
    for (const s of d.snacks ?? []) if (s) out.push(s);
  }
  return out;
}
