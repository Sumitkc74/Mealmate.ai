import type {
  GroceryCategory,
  GroceryItem,
  MealPlan,
  Nutrition,
  PantryItem,
  Recipe,
  WeeklyNutrition,
} from '@/types';
import { newGuestId, useGuestStore } from '@/stores/guestStore';
import { findAllergyConflict, type AllergyConflict } from '@/lib/allergens';
import { createPantryMatchAssessor } from '@/lib/ingredientMatch';
import { DAYS_OF_WEEK } from '@/lib/week';
import {
  MEAL_SLOTS,
  effectivePortions,
  normalizeMealPlan,
  slotItems,
} from '@/lib/mealPlanSlots';

/**
 * Client-side mirrors of the server's grocery aggregation and weekly
 * nutrition math, for guest meal plans. Guest plans never reach the
 * server, so these run entirely in the browser.
 */

const VOLUME_TO_ML: Record<string, number> = {
  ml: 1,
  milliliter: 1,
  milliliters: 1,
  millilitre: 1,
  millilitres: 1,
  l: 1000,
  liter: 1000,
  liters: 1000,
  litre: 1000,
  litres: 1000,
  cup: 240,
  cups: 240,
  tbsp: 15,
  tbs: 15,
  tablespoon: 15,
  tablespoons: 15,
  tsp: 5,
  teaspoon: 5,
  teaspoons: 5,
  'fl oz': 29.5735,
  floz: 29.5735,
  'fluid ounce': 29.5735,
  'fluid ounces': 29.5735,
  tbsps: 15,
  tsps: 5,
  mls: 1,
  ltr: 1000,
  ltrs: 1000,
  pint: 473.176,
  pints: 473.176,
  pt: 473.176,
  quart: 946.353,
  quarts: 946.353,
  qt: 946.353,
  gallon: 3785.41,
  gallons: 3785.41,
  gal: 3785.41,
};

const WEIGHT_TO_G: Record<string, number> = {
  g: 1,
  gram: 1,
  grams: 1,
  kg: 1000,
  kilogram: 1000,
  kilograms: 1000,
  oz: 28.3495,
  ounce: 28.3495,
  ounces: 28.3495,
  lb: 453.592,
  lbs: 453.592,
  pound: 453.592,
  pounds: 453.592,
  gm: 1,
  gms: 1,
  gramme: 1,
  grammes: 1,
  kgs: 1000,
  ozs: 28.3495,
};

/** Countable units folded to one spelling so clove + cloves merge. */
const COUNT_UNIT_ALIASES: Record<string, string> = {
  clove: 'cloves',
  pc: 'pcs',
  piece: 'pcs',
  pieces: 'pcs',
  count: 'pcs',
  whole: 'pcs',
  each: 'pcs',
  ea: 'pcs',
  unit: 'pcs',
  units: 'pcs',
  item: 'pcs',
  items: 'pcs',
  bunch: 'bunches',
  head: 'heads',
  stalk: 'stalks',
  sprig: 'sprigs',
  slice: 'slices',
  can: 'cans',
  package: 'packages',
  pkg: 'packages',
  pkgs: 'packages',
  packet: 'packages',
  packets: 'packages',
  bag: 'bags',
  box: 'boxes',
  bottle: 'bottles',
  jar: 'jars',
  carton: 'cartons',
  loaf: 'loaves',
  fillet: 'fillets',
  stick: 'sticks',
  sheet: 'sheets',
  drop: 'drops',
  pinch: 'pinches',
  dash: 'dashes',
  scoop: 'scoops',
  serving: 'servings',
};

/**
 * Keyword map for automatic categorization, checked in order: specific
 * phrases first (black pepper is a spice, bell pepper is produce, ice
 * cream is frozen not dairy, coconut milk is a pantry can), then frozen
 * (frozen peas are not produce), then the broad aisles. There is no
 * protein/fridge category in the taxonomy, so tofu/tempeh/seitan sit
 * with dairy — the refrigerated aisle they are sold from, with a
 * fridge-like shelf life. Matching is word-based (see
 * categorizeIngredient), so "ham" does not fire inside "champagne"
 * and "egg" does not fire inside "eggplant".
 * Mirror: client/src/lib/guestPlan.ts and
 * server/src/utils/groceryAggregator.ts must stay identical.
 */
const CATEGORY_KEYWORDS: Array<{ category: GroceryCategory; words: string[] }> = [
  { category: 'spices', words: ['black pepper', 'white pepper', 'peppercorn', 'chili flakes', 'chilli flakes', 'red pepper flakes', 'chili powder', 'chilli powder', 'curry powder', 'garam masala', 'garlic powder', 'onion powder', 'ginger powder', 'turmeric powder', 'mustard seed'] },
  { category: 'pantry', words: ['peanut butter', 'almond butter', 'cashew butter', 'coconut milk', 'coconut cream', 'tomato sauce', 'tomato paste', 'canned tomato', 'fish sauce', 'oyster sauce', 'chicken broth', 'chicken stock', 'beef broth', 'beef stock', 'vegetable broth', 'vegetable stock', 'egg noodle'] },
  { category: 'produce', words: ['bell pepper', 'chili pepper', 'chilli pepper', 'jalapeno', 'green onion', 'spring onion', 'sweet potato'] },
  { category: 'beverages', words: ['coconut water', 'lemon juice', 'lime juice', 'orange juice', 'apple juice', 'hot chocolate'] },
  { category: 'frozen', words: ['frozen', 'ice cream', 'sorbet', 'popsicle'] },
  {
    category: 'produce',
    words: [
      'tomato', 'onion', 'garlic', 'lettuce', 'spinach', 'carrot', 'pepper',
      'cucumber', 'apple', 'banana', 'lemon', 'lime', 'broccoli', 'potato',
      'celery', 'mushroom', 'avocado', 'kale', 'cilantro', 'parsley', 'basil',
      'ginger', 'zucchini', 'courgette', 'eggplant', 'aubergine', 'cauliflower',
      'cabbage', 'corn', 'pea', 'green bean', 'bean sprout', 'sprout', 'leek',
      'shallot', 'radish', 'beet', 'beetroot', 'squash', 'pumpkin', 'orange',
      'grape', 'strawberry', 'blueberry', 'raspberry', 'blackberry', 'mango',
      'pineapple', 'pear', 'peach', 'plum', 'melon', 'watermelon', 'kiwi',
      'herb', 'mint', 'dill', 'chive', 'scallion', 'arugula', 'rocket',
      'asparagus', 'artichoke', 'okra', 'turnip', 'parsnip', 'fennel',
      'bok choy', 'choy', 'yam', 'plantain', 'coconut', 'cherry', 'fig',
      'pomegranate', 'papaya', 'guava', 'lychee', 'tamarind', 'lemongrass',
      'galangal', 'turmeric root', 'chili', 'chilli', 'capsicum', 'brinjal',
      'lady finger', 'bitter gourd', 'ridge gourd', 'drumstick', 'curry leaf',
      'curry leaves', 'coriander leaf', 'fenugreek leaf', 'mustard green',
    ],
  },
  {
    category: 'dairy',
    words: [
      'milk', 'cheese', 'butter', 'yogurt', 'yoghurt', 'cream', 'mozzarella',
      'parmesan', 'feta', 'cheddar', 'sour cream', 'egg', 'tofu', 'tempeh',
      'seitan', 'paneer', 'ghee', 'curd', 'kefir', 'ricotta', 'halloumi',
      'brie', 'gouda', 'provolone', 'swiss', 'mascarpone', 'buttermilk',
      'half and half', 'whipping cream', 'heavy cream', 'custard',
    ],
  },
  {
    category: 'meat',
    words: [
      'chicken', 'beef', 'pork', 'lamb', 'bacon', 'sausage', 'turkey', 'ham',
      'steak', 'ground beef', 'mince', 'mutton', 'goat', 'duck', 'veal',
      'salami', 'pepperoni', 'prosciutto', 'chorizo', 'meatball', 'ribeye',
      'brisket', 'pancetta', 'hot dog', 'frankfurter', 'buffalo meat',
    ],
  },
  {
    category: 'seafood',
    words: [
      'salmon', 'tuna', 'shrimp', 'prawn', 'fish', 'cod', 'tilapia', 'crab',
      'lobster', 'squid', 'octopus', 'mussel', 'clam', 'oyster', 'scallop',
      'anchovy', 'sardine', 'mackerel', 'trout', 'haddock', 'halibut',
      'sea bass', 'snapper', 'catfish', 'eel', 'seaweed', 'nori',
    ],
  },
  {
    category: 'bakery',
    words: [
      'bread', 'tortilla', 'bagel', 'bun', 'baguette', 'pita', 'naan',
      'croissant', 'muffin', 'roll', 'wrap', 'flatbread', 'chapati', 'roti',
      'paratha', 'cake', 'pastry', 'donut', 'doughnut', 'pie crust',
      'pizza dough', 'sourdough', 'brioche', 'crumpet', 'pancake mix',
    ],
  },
  {
    category: 'pantry',
    words: [
      'flour', 'sugar', 'salt', 'rice', 'pasta', 'oil', 'vinegar', 'soy sauce',
      'broth', 'stock', 'bean', 'lentil', 'oats', 'oat', 'cereal', 'honey',
      'syrup', 'spaghetti', 'noodle', 'quinoa', 'couscous', 'chickpea',
      'garbanzo', 'kidney bean', 'black bean', 'pinto', 'dal', 'daal',
      'bulgur', 'barley', 'millet', 'buckwheat', 'semolina', 'cornmeal',
      'polenta', 'breadcrumb', 'panko', 'ketchup', 'mayonnaise', 'mayo',
      'mustard', 'hot sauce', 'sriracha', 'bbq sauce', 'worcestershire',
      'fish sauce', 'oyster sauce', 'hoisin', 'tahini', 'miso', 'jam',
      'jelly', 'marmalade', 'nutella', 'cocoa', 'chocolate', 'baking powder',
      'baking soda', 'yeast', 'cornstarch', 'cornflour', 'arrowroot',
      'gelatin', 'agar', 'vanilla extract', 'olive', 'pickle', 'capers',
      'sun dried tomato', 'raisin', 'dried fruit', 'date', 'prune', 'fig jam',
      'canned', 'tin of', 'ramen', 'udon', 'soba', 'vermicelli', 'macaroni',
      'penne', 'fusilli', 'lasagna', 'pizza', 'popcorn kernel', 'chia',
      'flax', 'sesame', 'sunflower seed', 'pumpkin seed', 'quinoa flour',
      'rice flour', 'gram flour', 'besan', 'atta', 'maida', 'suji', 'rava',
      'poha', 'sago', 'tapioca', 'jaggery', 'molasses', 'maple syrup',
      'agave', 'stevia', 'protein powder',
    ],
  },
  {
    category: 'beverages',
    words: [
      'water', 'juice', 'coffee', 'tea', 'wine', 'beer', 'soda', 'cola',
      'lemonade', 'smoothie', 'kombucha', 'sparkling water', 'tonic',
      'ginger ale', 'energy drink', 'sports drink', 'cider', 'whisky',
      'whiskey', 'vodka', 'gin', 'rum', 'tequila', 'champagne', 'prosecco',
      'matcha', 'espresso', 'cocoa mix', 'hot chocolate',
    ],
  },
  {
    category: 'snacks',
    words: [
      'chips', 'crisp', 'cracker', 'cookie', 'biscuit', 'nut', 'almond',
      'cashew', 'peanut', 'walnut', 'pecan', 'hazelnut', 'pistachio',
      'trail mix', 'granola', 'granola bar', 'protein bar', 'candy',
      'gummy', 'pretzel', 'popcorn', 'rice cake', 'seaweed snack',
    ],
  },
  {
    category: 'spices',
    words: [
      'pepper', 'cumin', 'paprika', 'oregano', 'thyme', 'cinnamon',
      'turmeric', 'coriander', 'cayenne', 'nutmeg', 'rosemary', 'cardamom',
      'clove', 'bay leaf', 'bay leaves', 'garam masala', 'masala',
      'curry powder', 'chili powder', 'chilli powder', 'ginger powder',
      'garlic powder', 'onion powder', 'mustard seed', 'fenugreek',
      'fennel seed', 'caraway', 'saffron', 'star anise', 'anise', 'allspice',
      'sage', 'tarragon', 'marjoram', 'sumac', 'zaatar', 'five spice',
      'smoked paprika', 'turmeric powder', 'spice', 'seasoning',
    ],
  },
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

/**
 * Category for an ingredient name. Word-based matching (optional plural
 * ending) instead of raw substring, so short keywords cannot fire
 * inside unrelated words: "ham" in champagne, "tea" in steak, "nut"
 * in donut/coconut, "egg" in eggplant.
 */
export function categorizeIngredient(ingredient: string): GroceryCategory {
  const name = ` ${ingredient.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
  for (const { category, words } of CATEGORY_KEYWORDS) {
    if (
      words.some((w) => {
        const phrase = w.replace(/[^a-z0-9]+/g, ' ');
        return (
          name.includes(` ${phrase} `) ||
          name.includes(` ${phrase}s `) ||
          name.includes(` ${phrase}es `)
        );
      })
    ) {
      return category;
    }
  }
  return 'other';
}

/** Canonical unit spelling: lowercase, no periods, single spaces. */
export function canonicalUnit(unit: string | undefined): string {
  return (unit ?? '').toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();
}

export function normalizeUnit(
  qty: number | undefined,
  unit: string | undefined
): { quantity: number; unit: string } | null {
  if (qty === undefined || qty <= 0) return null;
  const u = canonicalUnit(unit);
  if (!u) return { quantity: qty, unit: '' };
  const volMul = VOLUME_TO_ML[u];
  if (volMul !== undefined) return { quantity: qty * volMul, unit: 'ml' };
  const wMul = WEIGHT_TO_G[u];
  if (wMul !== undefined) return { quantity: qty * wMul, unit: 'g' };
  return { quantity: qty, unit: COUNT_UNIT_ALIASES[u] ?? u };
}

/**
 * Primary amount for a multi-unit line. NOT the largest raw number —
 * 5 ml must not outrank 4 cloves of garlic. Weight wins, then volume,
 * then a unitless count, then other named units (alphabetical, stable).
 */
export function pickPrimaryAmount<T extends { quantity: number; unit?: string }>(
  amounts: readonly T[] | undefined
): T | undefined {
  if (!amounts || amounts.length === 0) return undefined;
  const COUNT_UNITS = new Set(Object.values(COUNT_UNIT_ALIASES));
  const rank = (unit: string | undefined): number => {
    const u = canonicalUnit(unit);
    if (u === 'g') return 0;
    if (COUNT_UNITS.has(u)) return 1;
    if (u === '') return 2;
    if (u === 'ml') return 3;
    return 4;
  };
  return [...amounts].sort((a, b) => {
    const byRank = rank(a.unit) - rank(b.unit);
    if (byRank !== 0) return byRank;
    const byUnit = canonicalUnit(a.unit).localeCompare(canonicalUnit(b.unit));
    if (byUnit !== 0) return byUnit;
    return b.quantity - a.quantity;
  })[0];
}

export interface PantryAssessment {
  inPantry: boolean;
  pantryStatus?: 'insufficient' | 'expired';
  /** Shared pantry formula (lib/ingredientMatch): percent + 0..1 credit. */
  pantryPercent: number;
  pantryCredit: number;
}

const UNICODE_FRACTIONS: Record<string, number> = {
  '½': 1 / 2, '¼': 1 / 4, '¾': 3 / 4, '⅓': 1 / 3, '⅔': 2 / 3,
  '⅛': 1 / 8, '⅜': 3 / 8, '⅝': 5 / 8, '⅞': 7 / 8,
};

/**
 * Parse a pantry quantity ("500", "1.5", "1/2", "1 1/2", "1½", "½",
 * optionally with trailing unit text like "500g" / "1/2 cup"); null
 * when not numeric. A bare fraction must not read as its numerator:
 * "1/2" is 0.5, not 1.
 */
export function parsePantryQuantity(
  raw: string | number | undefined
): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (!raw) return null;
  const text = String(raw).trim();
  // Mixed number: "1 1/2" or "1-1/2".
  let match = text.match(/^(-?\d+)\s*[- ]\s*(\d+)\s*\/\s*(\d+)/);
  if (match) {
    const denominator = Number(match[3]);
    if (denominator === 0) return null;
    const whole = Number(match[1]);
    const value = Math.abs(whole) + Number(match[2]) / denominator;
    return whole < 0 ? -value : value;
  }
  // Plain fraction: "1/2".
  match = text.match(/^(-?\d+)\s*\/\s*(\d+)/);
  if (match) {
    const denominator = Number(match[2]);
    return denominator === 0 ? null : Number(match[1]) / denominator;
  }
  // Unicode fraction, optionally after a whole part: "½", "1½", "1 ½".
  match = text.match(/^(-?\d+)?\s*([½¼¾⅓⅔⅛⅜⅝⅞])/);
  if (match) {
    const whole = match[1] ? Number(match[1]) : 0;
    const value = Math.abs(whole) + (UNICODE_FRACTIONS[match[2]!] ?? 0);
    return whole < 0 ? -value : value;
  }
  match = text.match(/^-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const value = Number(match[0]);
  return Number.isFinite(value) ? value : null;
}

/**
 * Quantity/expiry-aware pantry matching with allocation across lines
 * (mirror of the server assessor): expired-only stock and clearly
 * insufficient comparable quantities are NOT inPantry; unknown or
 * incomparable quantities cannot prove insufficiency, so they count.
 */
export function createPantryAssessor(
  pantry: PantryItem[] | undefined,
  now: Date = new Date()
): (ingredient: string, needed: Array<{ quantity: number; unit?: string }>) => PantryAssessment {
  // One shared formula with the recipe card/detail/cookable filter
  // (lib/ingredientMatch), allocating stock across lines in order.
  const assess = createPantryMatchAssessor(pantry, now);
  return (ingredient, needed) => {
    const match = assess(
      needed.length > 0
        ? needed.map((n) => ({ name: ingredient, quantity: n.quantity, unit: n.unit }))
        : [{ name: ingredient }]
    );
    if (!match) return { inPantry: false, pantryPercent: 0, pantryCredit: 0 };
    const detail = match.details[0];
    return {
      inPantry: match.cookable,
      pantryStatus:
        detail?.status === 'expired'
          ? 'expired'
          : match.cookable
            ? undefined
            : 'insufficient',
      pantryPercent: match.percent,
      pantryCredit: detail?.credit ?? 0,
    };
  };
}

/** Total amounts a line needs (portionAmounts scaled, else quantity). */
export function itemNeededAmounts(
  item: Pick<GroceryItem, 'quantity' | 'unit' | 'portions' | 'portionAmounts'>
): Array<{ quantity: number; unit?: string }> {
  if (item.portionAmounts && item.portionAmounts.length > 0) {
    const portions = item.portions ?? 1;
    return item.portionAmounts.map((a) => ({ quantity: a.quantity * portions, unit: a.unit }));
  }
  return item.quantity !== undefined ? [{ quantity: item.quantity, unit: item.unit }] : [];
}

/**
 * Re-assess every line against the CURRENT pantry so badges are not a
 * generation-time snapshot. Allocation runs in list order.
 */
export function assessItemsPantry(
  items: readonly GroceryItem[],
  pantry: PantryItem[] | undefined,
  now: Date = new Date()
): GroceryItem[] {
  const assess = createPantryAssessor(pantry, now);
  return items.map((item) => {
    const { inPantry, pantryStatus, pantryPercent, pantryCredit } = assess(
      item.ingredient,
      itemNeededAmounts(item)
    );
    return { ...item, inPantry, pantryStatus, pantryPercent, pantryCredit };
  });
}

/**
 * Apply a portions change to a line: planned portions are a floor, the
 * excess is tracked as manualExtraPortions, quantity rescales from the
 * primary per-portion amount, and the line unchecks (the amount to buy
 * changed).
 */
export function applyPortionsToItem(item: GroceryItem, portions: number): GroceryItem {
  const oldPortions = item.portions ?? 1;
  const portionAmounts =
    item.portionAmounts && item.portionAmounts.length > 0
      ? item.portionAmounts
      : item.quantity !== undefined
        ? [{ quantity: item.quantity / oldPortions, unit: item.unit }]
        : undefined;
  const planned =
    item.plannedPortions ?? (item.sources && item.sources.length > 0 ? oldPortions : 0);
  const nextPortions = Math.max(portions, planned, 1);
  const primary = pickPrimaryAmount(portionAmounts);
  return {
    ...item,
    portionAmounts,
    plannedPortions: planned,
    manualExtraPortions: Math.max(0, nextPortions - planned),
    portions: nextPortions,
    quantity: primary ? primary.quantity * nextPortions : item.quantity,
    unit: primary?.unit ?? item.unit,
    checked: nextPortions !== oldPortions ? false : item.checked,
  };
}

function recipeFromSlot(value: unknown): Recipe | null {
  if (!value || typeof value === 'string') return null;
  return value as Recipe;
}

/** Collect the recipes assigned across all slots of a plan. */
export function collectPlanRecipes(plan: MealPlan): Recipe[] {
  return collectPlanOccurrences(plan).map((o) => o.recipe);
}

/**
 * Planned occurrences with servings to cook (explicit portions, else
 * the recipe's servings), mirroring the server's collectRecipesFromPlan.
 */
export function collectPlanOccurrences(
  plan: MealPlan
): Array<{ recipe: Recipe; portionsToCook: number }> {
  const out: Array<{ recipe: Recipe; portionsToCook: number }> = [];
  for (const day of normalizeMealPlan(plan).days) {
    for (const slot of MEAL_SLOTS) {
      for (const item of slotItems(day[slot])) {
        const r = recipeFromSlot(item);
        if (r) out.push({ recipe: r, portionsToCook: effectivePortions(day, slot, item) });
      }
    }
  }
  return out;
}

/**
 * First allergy conflict for one recipe against the guest's saved
 * allergies, or `null` when no conflict is found. Uses the same matcher as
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
 * recipes never reach the plan; the rest pass through unchanged.
 * With no allergies saved, the list is returned as-is.
 */
export function filterAllergyConflictRecipes(recipes: Recipe[], allergies: string[]): Recipe[] {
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
  const assessPantry = createPantryAssessor(pantry);
  const bucket = new Map<
    string,
    { item: GroceryItem; amounts: Map<string, number>; instances: Set<number> }
  >();

  collectPlanOccurrences(plan).forEach(({ recipe, portionsToCook }, recipeIndex) => {
    // Quantities scale by servings-to-cook / recipe servings; at the
    // default (portions = servings) this is the full recipe, as before.
    const scale = recipe.servings ? portionsToCook / recipe.servings : 1;
    const recipeTitle = (recipe.title ?? '').trim();
    for (const ing of recipe.ingredients) {
      const name = canonicalIngredientName(ing.name);
      if (!name) continue;
      const normalized = normalizeUnit(
        ing.quantity === undefined ? undefined : ing.quantity * scale,
        ing.unit
      );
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
            inPantry: false,
            sources: [],
          },
          amounts: new Map(),
          instances: new Set(),
        };
        bucket.set(key, entry);
      }
      entry.instances.add(recipeIndex);
      if (normalized) {
        // No rounding during accumulation — rounding each addition drifts
        // (0.04 + 0.04 -> 0.0); display formatting rounds instead.
        entry.amounts.set(unitKey, (entry.amounts.get(unitKey) ?? 0) + normalized.quantity);
      }
      if (recipeTitle) {
        // Merge contributions from the same recipe in the same unit
        // instead of duplicate chips (identity by recipe id where
        // available, title as fallback). Different units stay separate.
        const sources = entry.item.sources ?? [];
        const prior = sources.find((s) => {
          if ((s.unit ?? '') !== unitKey) return false;
          if (s.recipe && recipe.id) return s.recipe === recipe.id;
          return s.title.toLowerCase() === recipeTitle.toLowerCase();
        });
        if (prior) {
          if (prior.quantity !== undefined && normalized) {
            prior.quantity += normalized.quantity;
          } else if (prior.quantity === undefined) {
            prior.quantity = normalized?.quantity;
          }
          entry.item.sources = sources;
        } else {
          entry.item.sources = [
            ...sources,
            {
              recipe: recipe.id,
              title: recipeTitle,
              quantity: normalized?.quantity,
              unit: unitKey || undefined,
            },
          ];
        }
      }
    }
  });
  return [...bucket.values()].map(({ item, amounts, instances }) => {
    item.portions = Math.max(1, instances.size);
    item.plannedPortions = item.portions;
    item.manualExtraPortions = 0;
    if (amounts.size > 0) {
      item.portionAmounts = [...amounts.entries()].map(([unit, qty]) => ({
        quantity: qty / item.portions!,
        unit: unit || undefined,
      }));
    }
    const primary = pickPrimaryAmount(
      [...amounts.entries()].map(([unit, quantity]) => ({ quantity, unit: unit || undefined }))
    );
    if (primary) {
      item.quantity = primary.quantity;
      item.unit = primary.unit;
    }
    const assessment = assessPantry(item.ingredient, itemNeededAmounts(item));
    item.inPantry = assessment.inPantry;
    item.pantryStatus = assessment.pantryStatus;
    return item;
  });
}

function generatedItemKeys(item: GroceryItem): { idKey?: string; titleKey: string } {
  const name = canonicalIngredientName(item.ingredient);
  const source = item.sources?.[0];
  return {
    idKey: source?.recipe ? `${name}::id:${source.recipe}` : undefined,
    titleKey: `${name}::title:${(source?.title ?? '').toLowerCase()}`,
  };
}

function portionAmountsEqual(
  a: GroceryItem['portionAmounts'],
  b: GroceryItem['portionAmounts']
): boolean {
  const norm = (amounts: GroceryItem['portionAmounts']) =>
    new Map((amounts ?? []).map((x) => [canonicalUnit(x.unit), x.quantity]));
  const mapA = norm(a);
  const mapB = norm(b);
  if (mapA.size !== mapB.size) return false;
  for (const [unit, qty] of mapA) {
    const other = mapB.get(unit);
    if (other === undefined || Math.abs(other - qty) > 1e-9) return false;
  }
  return true;
}

/**
 * Carry user state into a regenerated list (mirror of the server's
 * mergeRegeneratedItems):
 * - identity by recipe id where available (title only when the previous
 *   line has no id);
 * - portions = fresh planned + tracked manualExtraPortions, so a
 *   shrinking plan shrinks the line;
 * - checked carries ONLY when total portions and per-portion amounts
 *   are unchanged — growth or shrink unchecks;
 * - all manual lines are preserved, including separate lines for the
 *   same ingredient;
 * - pantry badges re-assess against the current pantry (defaults to the
 *   guest store's pantry, so existing callers refresh manual badges too).
 */
export function mergeRegeneratedGroceryItems(
  fresh: GroceryItem[],
  previousItems: GroceryItem[],
  pantry: PantryItem[] = useGuestStore.getState().pantry
): GroceryItem[] {
  const prevByIdKey = new Map<string, GroceryItem>();
  const prevByTitleKey = new Map<string, GroceryItem>();
  for (const prev of previousItems) {
    if (!prev.sources || prev.sources.length === 0) continue;
    const { idKey, titleKey } = generatedItemKeys(prev);
    if (idKey && !prevByIdKey.has(idKey)) prevByIdKey.set(idKey, prev);
    if (!idKey && !prevByTitleKey.has(titleKey)) prevByTitleKey.set(titleKey, prev);
  }
  const merged = fresh.map((item) => {
    const { idKey, titleKey } = generatedItemKeys(item);
    const prev = (idKey ? prevByIdKey.get(idKey) : undefined) ?? prevByTitleKey.get(titleKey);
    const planned = item.plannedPortions ?? item.portions ?? 1;
    const manualExtra = Math.max(0, prev?.manualExtraPortions ?? 0);
    const portions = planned + manualExtra;
    const primary = pickPrimaryAmount(item.portionAmounts);
    const unchanged =
      prev !== undefined &&
      (prev.portions ?? 1) === portions &&
      portionAmountsEqual(prev.portionAmounts, item.portionAmounts);
    return {
      ...item,
      plannedPortions: planned,
      manualExtraPortions: manualExtra,
      portions,
      quantity: primary ? primary.quantity * portions : item.quantity,
      unit: primary?.unit ?? item.unit,
      checked: unchanged ? Boolean(prev?.checked) : false,
    };
  });
  const manual = previousItems
    .filter((i) => !i.sources || i.sources.length === 0)
    .map((i) => ({ ...i }));
  return assessItemsPantry([...merged, ...manual], pantry);
}

const SHELF_LIFE_DAYS: Record<string, number> = {
  produce: 5,
  dairy: 7,
  meat: 3,
  seafood: 2,
  bakery: 5,
  frozen: 180,
  pantry: 90,
  beverages: 30,
  snacks: 60,
  spices: 365,
  other: 14,
};

/**
 * Plan a guest checked-items transfer into the pantry (mirror of the
 * server plan): pantry-covered lines are skipped, every portionAmount
 * transfers, and amounts merge into existing entries by canonical
 * name + normalised unit instead of duplicating them.
 */
export function planGuestPantryTransfer(
  items: GroceryItem[],
  pantry: PantryItem[],
  now: Date = new Date()
): { pantry: PantryItem[]; count: number; remaining: GroceryItem[] } {
  const assessed = assessItemsPantry(items, pantry, now);
  const toTransfer = assessed.filter((i) => i.checked && !i.inPantry);
  const remaining = assessed.filter((i) => !(i.checked && !i.inPantry));
  const nextPantry: PantryItem[] = pantry.map((p) => ({ ...p }));

  for (const item of toTransfer) {
    const days = SHELF_LIFE_DAYS[item.category] ?? 14;
    const expiresAt = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
    const amounts = itemNeededAmounts(item);
    const entries =
      amounts.length > 0
        ? amounts
        : [{ quantity: undefined as number | undefined, unit: item.unit }];
    for (const amount of entries) {
      const normalized =
        amount.quantity !== undefined ? normalizeUnit(amount.quantity, amount.unit) : null;
      const unit = normalized?.unit || undefined;
      const quantity = normalized?.quantity ?? amount.quantity;
      const existing =
        quantity !== undefined
          ? nextPantry.find(
              (p) =>
                canonicalIngredientName(p.ingredient) ===
                  canonicalIngredientName(item.ingredient) &&
                (normalizeUnit(parsePantryQuantity(p.quantity) ?? undefined, p.unit)?.unit ??
                  canonicalUnit(p.unit)) === (unit ?? '') &&
                parsePantryQuantity(p.quantity) !== null
            )
          : undefined;
      if (existing && quantity !== undefined) {
        const existingQty = parsePantryQuantity(existing.quantity) ?? 0;
        const existingNormalized = normalizeUnit(existingQty, existing.unit);
        existing.quantity = String((existingNormalized?.quantity ?? existingQty) + quantity);
        existing.unit = unit;
        const existingExpiry = existing.expiresAt ? new Date(existing.expiresAt) : null;
        if (!existingExpiry || existingExpiry.getTime() < expiresAt.getTime()) {
          existing.expiresAt = expiresAt.toISOString();
        }
        existing.addedAt = now.toISOString();
      } else {
        nextPantry.push({
          ingredient: item.ingredient,
          quantity: quantity !== undefined ? String(quantity) : undefined,
          unit,
          category: item.category,
          addedAt: now.toISOString(),
          expiresAt: expiresAt.toISOString(),
        });
      }
    }
  }

  return {
    pantry: nextPantry,
    count: toTransfer.length,
    remaining: assessItemsPantry(remaining, nextPantry, now),
  };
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
 * each planned meal counts per-serving x portions (servings to cook,
 * default the recipe's servings) — the household total cooked.
 */
export function computeGuestWeeklyNutrition(plan: MealPlan): WeeklyNutrition {
  const missingMeals: NonNullable<WeeklyNutrition['missingMeals']> = [];
  const days = DAYS_OF_WEEK.map((day) => {
    const dayDoc = normalizeMealPlan(plan).days.find((d) => d.day === day);
    const total: Required<Nutrition> = { ...EMPTY_NUTRITION };
    if (dayDoc) {
      for (const slot of MEAL_SLOTS) {
        for (const value of slotItems(dayDoc[slot])) {
          const r = recipeFromSlot(value);
          const n = r?.nutrition;
          const missingFields = (
            ['calories', 'protein', 'carbs', 'fat'] as const
          ).filter(
            (field) => typeof n?.[field] !== 'number' || !Number.isFinite(n[field])
          );
          if (missingFields.length > 0) {
            missingMeals.push({
              title: r?.title?.trim() || 'Unnamed planned meal',
              day,
              slot,
              missingFields,
            });
          }
          if (!n) continue;
          const servings = effectivePortions(dayDoc, slot, value);
          total.calories += (n.calories ?? 0) * servings;
          total.protein += (n.protein ?? 0) * servings;
          total.carbs += (n.carbs ?? 0) * servings;
          total.fat += (n.fat ?? 0) * servings;
          total.fiber += (n.fiber ?? 0) * servings;
          total.sugar += (n.sugar ?? 0) * servings;
          total.sodium += (n.sodium ?? 0) * servings;
        }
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
  return {
    days,
    total,
    average,
    mealsMissingNutrition: missingMeals.length,
    missingMeals,
    complete: missingMeals.length === 0,
    units: {
      calories: 'kcal',
      protein: 'g',
      carbs: 'g',
      fat: 'g',
      fiber: 'g',
      sugar: 'g',
      sodium: 'mg',
    },
  };
}
