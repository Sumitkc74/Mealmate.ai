/**
 * Grocery aggregator — merges duplicate ingredients across many recipes
 * into a single shopping list, with simple unit normalization and
 * heuristic category assignment.
 */
import type { IRecipe, IRecipeIngredient } from '../models/Recipe';
import type { IGroceryItem, GroceryCategory } from '../models/GroceryList';
import type { Types } from 'mongoose';
import { createPantryMatchAssessor } from './pantryMatch';

interface RecipeWithServings {
  ingredients: IRecipeIngredient[];
  servings?: number;
  /**
   * Servings to cook for this planned occurrence (explicit portions,
   * else the recipe's servings). Ingredient quantities scale by
   * portionsToCook / servings; absent or equal to servings = full
   * recipe quantities, exactly as before portions existed.
   */
  portionsToCook?: number;
  /** Mongo ObjectId of the source recipe — used to attribute grocery items. */
  _id?: Types.ObjectId | string;
  /** Display title of the source recipe — shown beneath each grocery line. */
  title?: string;
}

/** A pantry entry as stored on the user (quantity is a free-text string). */
export interface PantryEntryLike {
  ingredient: string;
  quantity?: string | number;
  unit?: string;
  expiresAt?: Date | string;
}

interface AggregateOptions {
  /** Pantry items to mark as already at home (quantity/expiry-aware). */
  pantry?: PantryEntryLike[];
}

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
  { category: 'dairy', words: ['firm tofu', 'extra firm tofu', 'silken tofu'] },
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

/**
 * Prep/descriptor words that don't change what you buy. Stripped for
 * matching (and display) so "fresh chopped cilantro" and "cilantro" are
 * one grocery line. Deliberately NOT stripped: cooked, dried, frozen,
 * ground, colors (red onion ≠ onion) — those are different purchases.
 */
const DESCRIPTOR_WORDS = new Set([
  'fresh',
  'chopped',
  'diced',
  'minced',
  'sliced',
  'grated',
  'peeled',
  'boneless',
  'skinless',
  'large',
  'medium',
  'small',
  'ripe',
  'organic',
  'raw',
  'finely',
  'roughly',
  'thinly',
  'coarsely',
  'extra',
  'virgin',
  'granulated',
]);

/** Words whose trailing "s" is not a plural. */
const SINGULAR_EXCEPTIONS = new Set([
  'hummus',
  'asparagus',
  'couscous',
  'oats',
  'molasses',
  'swiss',
]);

function singularize(word: string): string {
  if (word === 'leaves') return 'leaf';
  if (SINGULAR_EXCEPTIONS.has(word) || word.length <= 2) return word;
  if (word === 'chilies' || word === 'chillies') return 'chili';
  if (word === 'chilli') return 'chili';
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
export function categorize(ingredient: string): GroceryCategory {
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

interface NormalizedQty {
  quantity: number;
  unit: string;
}

/** Canonical unit spelling: lowercase, no periods, single spaces. */
export function canonicalUnit(unit: string | undefined): string {
  return (unit ?? '').toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();
}

export function normalizeUnit(
  qty: number | undefined,
  unit: string | undefined
): NormalizedQty | null {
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
 * Every amount stays in portionAmounts/sources regardless.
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

/**
 * Required vs pantry vs still-to-buy for one compatible (same normalised
 * unit) amount. `pantry` is the stock allocated to this line, capped at
 * `required`; `remaining` is what still needs buying. Only computed when
 * the pantry quantity is known and in a unit comparable with the need —
 * unknown, expired-only, or incomparable stock yields no amounts rather
 * than a guessed split.
 */
export interface PantryAmount {
  required: number;
  pantry: number;
  remaining: number;
  unit?: string;
}

export interface PantryAssessment {
  inPantry: boolean;
  pantryStatus?: 'insufficient' | 'expired';
  pantryAmounts?: PantryAmount[];
  /** Shared pantry formula (utils/pantryMatch): percent + 0..1 credit. */
  pantryPercent: number;
  pantryCredit: number;
}

/** A grocery line with its transient pantry split attached (not persisted). */
export type AssessedGroceryItem<T extends IGroceryItem = IGroceryItem> = T & {
  pantryAmounts?: PantryAmount[];
  pantryPercent?: number;
  pantryCredit?: number;
};

const UNICODE_FRACTIONS: Record<string, number> = {
  '½': 1 / 2,
  '¼': 1 / 4,
  '¾': 3 / 4,
  '⅓': 1 / 3,
  '⅔': 2 / 3,
  '⅛': 1 / 8,
  '⅜': 3 / 8,
  '⅝': 5 / 8,
  '⅞': 7 / 8,
};

/**
 * Parse a pantry quantity ("500", "1.5", "1/2", "1 1/2", "1½", "½",
 * optionally with trailing unit text like "500g" / "1/2 cup"); null
 * when not numeric. A bare fraction must not read as its numerator:
 * "1/2" is 0.5, not 1.
 */
export function parsePantryQuantity(raw: string | number | undefined): number | null {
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
 * Quantity/expiry-aware pantry matching with allocation: one assessor
 * instance tracks remaining stock, so the same 100 g in the pantry cannot
 * mark two 80 g recipe lines as covered. Rules, conservative where the
 * data cannot prove insufficiency:
 * - no pantry match -> not in pantry;
 * - only expired matches -> pantryStatus 'expired', not in pantry;
 * - any unexpired match with an unknown quantity -> in pantry (cannot
 *   prove it falls short);
 * - all quantities known but in units incomparable with the need ->
 *   in pantry (cannot prove it falls short);
 * - comparable quantities below the need -> 'insufficient';
 * - comparable quantities covering the need -> in pantry, and the stock
 *   is allocated (deducted) for later lines.
 * Comparable amounts also report the required/pantry/remaining split
 * (`pantryAmounts`). Partial stock is allocated to the line it partly
 * covers, so a later line for the same food cannot reuse it.
 */
export function createPantryAssessor(
  pantry: PantryEntryLike[] | undefined,
  now: Date = new Date()
): (ingredient: string, needed: Array<{ quantity: number; unit?: string }>) => PantryAssessment {
  // One shared formula with the recipe card/detail/cookable filter
  // (utils/pantryMatch, mirroring client lib/ingredientMatch),
  // allocating stock across lines in order.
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
      pantryAmounts:
        detail?.amounts && detail.amounts.length > 0 ? detail.amounts : undefined,
      pantryPercent: match.percent,
      pantryCredit: detail?.credit ?? 0,
    };
  };
}

/** Total amounts a line needs (portionAmounts scaled, else quantity). */
export function itemNeededAmounts(
  item: Pick<IGroceryItem, 'quantity' | 'unit' | 'portions' | 'portionAmounts'>
): Array<{ quantity: number; unit?: string }> {
  if (item.portionAmounts && item.portionAmounts.length > 0) {
    const portions = item.portions ?? 1;
    return item.portionAmounts.map((a) => ({
      quantity: a.quantity * portions,
      unit: a.unit,
    }));
  }
  return item.quantity !== undefined ? [{ quantity: item.quantity, unit: item.unit }] : [];
}

/**
 * Re-assess every line against the CURRENT pantry (badges are not a
 * generation-time snapshot). Returns new item objects; allocation runs
 * in list order.
 */
export function assessItemsPantry<T extends IGroceryItem>(
  items: readonly T[],
  pantry: PantryEntryLike[] | undefined,
  now: Date = new Date()
): Array<AssessedGroceryItem<T>> {
  const assess = createPantryAssessor(pantry, now);
  return items.map((item) => {
    const { inPantry, pantryStatus, pantryAmounts, pantryPercent, pantryCredit } = assess(
      item.ingredient,
      itemNeededAmounts(item)
    );
    return { ...item, inPantry, pantryStatus, pantryAmounts, pantryPercent, pantryCredit };
  });
}

/**
 * Aggregate ingredients from multiple recipes into a grocery list.
 * Ingredients stay SEPARATE per recipe (chicken for Thukpa and chicken
 * for Momo are two lines, so each is findable under its recipe when
 * grouping by recipe); duplicates merge only within the same recipe,
 * including incompatible units there (garlic 4 cloves + 1 tsp in one
 * recipe is one line: amounts summed per unit, quantity/unit is the
 * primary amount (see pickPrimaryAmount), every contribution stays in
 * `sources`). Pantry lines are kept and marked, never dropped.
 */
export function aggregateGroceryItems(
  recipes: RecipeWithServings[],
  options: AggregateOptions = {}
): IGroceryItem[] {
  const bucket = new Map<
    string,
    { item: AssessedGroceryItem; amounts: Map<string, number>; instances: Set<number> }
  >();
  const assessPantry = createPantryAssessor(options.pantry);

  recipes.forEach((recipe, recipeIndex) => {
    const scale =
      recipe.portionsToCook && recipe.servings
        ? recipe.portionsToCook / recipe.servings
        : 1;
    const recipeTitle = (recipe.title ?? '').toString().trim();
    const recipeId = recipe._id != null ? recipe._id.toString() : undefined;
    const recipeKey = recipeId ?? (recipeTitle ? recipeTitle.toLowerCase() : `anon-${recipeIndex}`);

    for (const ing of recipe.ingredients) {
      const name = canonicalIngredientName(ing.name);
      // Plain water is not bought; coconut water etc. still count.
      if (!name || /^(warm |hot |cold |boiling |tap )?water$/.test(name)) continue;
      const normalized = normalizeUnit(
        ing.quantity === undefined ? undefined : ing.quantity * scale,
        ing.unit
      );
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
            inPantry: false,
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
        const prior = entry.item.sources.find((s) => {
          if ((s.unit ?? '') !== unitKey) return false;
          // Identity by recipe id where available; title only as fallback
          // (two different recipes can share a title).
          if (s.recipe != null && sourceEntry.recipe != null) {
            return s.recipe.toString() === sourceEntry.recipe.toString();
          }
          return s.title.toLowerCase() === sourceEntry.title.toLowerCase();
        });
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
    // Grocery-line portions = how many times the recipe is planned
    // (occurrences), unchanged by servings-to-cook: quantity already
    // carries each occurrence's portions/servings scale, and
    // portionAmounts is the average scaled share per occurrence, so a
    // manual extra portion adds one more average planned cook.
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
    // Already at home: keep the line and mark it (dropping it made whole
    // recipes silently vanish). Assessed in bucket order so pantry stock
    // is allocated across recipe lines, not counted twice.
    const assessment = assessPantry(item.ingredient, itemNeededAmounts(item));
    item.inPantry = assessment.inPantry;
    item.pantryStatus = assessment.pantryStatus;
    item.pantryAmounts = assessment.pantryAmounts;
    item.pantryPercent = assessment.pantryPercent;
    item.pantryCredit = assessment.pantryCredit;
    return item;
  });

  return items.sort((a, b) => {
    if (a.category !== b.category) return a.category.localeCompare(b.category);
    if (a.ingredient !== b.ingredient) return a.ingredient.localeCompare(b.ingredient);
    return (a.sources?.[0]?.title ?? '').localeCompare(b.sources?.[0]?.title ?? '');
  });
}

/** Identity of a generated line: ingredient + recipe id (title fallback). */
function generatedItemKeys(item: IGroceryItem): { idKey?: string; titleKey: string } {
  const name = canonicalIngredientName(item.ingredient);
  const source = item.sources?.[0];
  return {
    idKey: source?.recipe != null ? `${name}::id:${source.recipe.toString()}` : undefined,
    titleKey: `${name}::title:${(source?.title ?? '').toLowerCase()}`,
  };
}

function portionAmountsEqual(
  a: IGroceryItem['portionAmounts'],
  b: IGroceryItem['portionAmounts']
): boolean {
  const norm = (amounts: IGroceryItem['portionAmounts']) =>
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
 * Merge a freshly aggregated list with the previous list's user state.
 * Shared by POST /grocery/generate and the chat grocery regen so both
 * behave identically:
 * - identity by recipe id where available (title only when the previous
 *   line has no id, so a renamed recipe still matches but two distinct
 *   same-title recipes never cross-match);
 * - portions = fresh planned + tracked manualExtraPortions. The planned
 *   count wins: untracked legacy excess does not carry, so a shrinking
 *   plan shrinks the line;
 * - checked carries ONLY when total portions and per-portion amounts are
 *   unchanged. Any growth or shrink unchecks the line — the amount to
 *   buy changed, so a stale tick must not spread to the new quantity;
 * - manual lines (no sources) are all preserved, including intentional
 *   separate lines for the same ingredient;
 * - pantry badges are re-assessed against the current pantry for every
 *   line, manual included.
 */
export function mergeRegeneratedItems(
  fresh: IGroceryItem[],
  previousItems: IGroceryItem[],
  pantry: PantryEntryLike[] | undefined
): IGroceryItem[] {
  const prevByIdKey = new Map<string, IGroceryItem>();
  const prevByTitleKey = new Map<string, IGroceryItem>();
  for (const prev of previousItems) {
    if (!prev.sources || prev.sources.length === 0) continue;
    const { idKey, titleKey } = generatedItemKeys(prev);
    if (idKey && !prevByIdKey.has(idKey)) prevByIdKey.set(idKey, prev);
    // Title fallback only for previous lines without a recipe id.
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

/** Exact-clone signature, for folding duplicate lists without eating
 * intentional separate manual lines within one list. */
export function manualItemSignature(item: IGroceryItem): string {
  return [
    canonicalIngredientName(item.ingredient),
    item.quantity ?? '',
    canonicalUnit(item.unit),
    item.portions ?? 1,
    item.checked ? '1' : '0',
  ].join('::');
}

export interface PantryTransferEntry {
  ingredient: string;
  quantity?: string;
  unit?: string;
  category?: string;
  addedAt: Date;
  /** Absent when the entry has no expiry — never invented on transfer. */
  expiresAt?: Date;
}

/**
 * Plan a checked-items transfer into the pantry:
 * - lines the pantry already covers (assessed against current stock)
 *   are skipped and stay on the list, so re-transfer cannot duplicate;
 * - every portionAmount transfers (secondary units are not lost);
 * - amounts merge into an existing pantry entry with the same canonical
 *   name + normalised unit when both quantities are numeric, instead of
 *   piling up duplicate entries. Expired stock is never merged into
 *   (that would resurrect it as fresh) and an entry with no expiry
 *   keeps having none — transfer does not impose a 14-day expiry.
 * Returns the new pantry array, how many grocery lines transferred, and
 * the lines remaining on the list (badges refreshed).
 */
export function planPantryTransfer(
  items: IGroceryItem[],
  pantry: Array<PantryEntryLike & { category?: string; addedAt?: Date | string }>,
  shelfLifeDays: Record<string, number>,
  now: Date = new Date()
): { pantry: PantryTransferEntry[]; count: number; remaining: IGroceryItem[] } {
  const assessed = assessItemsPantry(items, pantry, now);
  const toTransfer = assessed.filter((i) => i.checked && !i.inPantry);
  const remaining = assessed.filter((i) => !(i.checked && !i.inPantry));

  const nextPantry: PantryTransferEntry[] = pantry.map((p) => {
    const expiresAt = p.expiresAt ? new Date(p.expiresAt) : undefined;
    return {
      ingredient: p.ingredient,
      quantity: p.quantity !== undefined ? String(p.quantity) : undefined,
      unit: p.unit,
      category: p.category,
      addedAt: p.addedAt ? new Date(p.addedAt) : now,
      // Preserve a real expiry exactly; no expiry stays no expiry, and
      // an unparsable stored date is dropped rather than replaced.
      expiresAt: expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt : undefined,
    };
  });

  for (const item of toTransfer) {
    const days = shelfLifeDays[item.category] ?? 14;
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
                parsePantryQuantity(p.quantity) !== null &&
                // Never merge fresh stock into an expired entry: the
                // expired quantity would come back to life with the
                // fresh expiry. It stays as its own expired entry and
                // the transfer lands in a new (or unexpired) one.
                !(p.expiresAt && p.expiresAt.getTime() <= now.getTime())
            )
          : undefined;
      if (existing && quantity !== undefined) {
        const existingQty = parsePantryQuantity(existing.quantity) ?? 0;
        const existingNormalized = normalizeUnit(existingQty, existing.unit);
        existing.quantity = String((existingNormalized?.quantity ?? existingQty) + quantity);
        existing.unit = unit;
        // A no-expiry entry stays no-expiry. Otherwise keep the
        // EARLIER expiry: extending it would also extend the older
        // stock already in the entry past its real expiry.
        if (existing.expiresAt && expiresAt.getTime() < existing.expiresAt.getTime()) {
          existing.expiresAt = expiresAt;
        }
        existing.addedAt = now;
      } else {
        nextPantry.push({
          ingredient: item.ingredient,
          quantity: quantity !== undefined ? String(quantity) : undefined,
          unit,
          category: item.category,
          addedAt: now,
          expiresAt,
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

/**
 * Convenience adapter that accepts populated MealPlan day docs.
 * Every item in every slot box is collected, drinks included; a
 * legacy single populated value is wrapped rather than dropped.
 * Each occurrence carries its servings to cook (explicit
 * day.portions[slot][recipeId], else the recipe's servings) so the
 * aggregator can scale quantities by portions/servings. A legacy
 * drinks item already present in a meal box is deduped, matching the
 * read-side drinks merge.
 */
export function collectRecipesFromPlan(
  days: Array<
    Partial<
      Record<
        'breakfast' | 'lunch' | 'dinner' | 'drinks' | 'snacks',
        IRecipe | Array<IRecipe | null> | null | undefined
      >
    > & {
      portions?: Partial<
        Record<'breakfast' | 'lunch' | 'dinner' | 'drinks' | 'snacks', Record<string, number>>
      >;
    }
  >,
  householdSize?: number | null
): RecipeWithServings[] {
  const out: RecipeWithServings[] = [];
  for (const d of days) {
    const visibleIds = new Set<string>();
    for (const slot of ['breakfast', 'lunch', 'dinner', 'drinks', 'snacks'] as const) {
      const value = d[slot];
      if (!value) continue;
      for (const recipe of Array.isArray(value) ? value : [value]) {
        if (!recipe) continue;
        const id = String((recipe as { _id?: unknown })._id ?? '');
        if (slot === 'drinks' && id && visibleIds.has(id)) continue;
        if (slot !== 'drinks' && id) visibleIds.add(id);
        const explicit = id ? d.portions?.[slot]?.[id] : undefined;
        out.push({
          ingredients: recipe.ingredients ?? [],
          servings: recipe.servings,
          _id: (recipe as { _id?: Types.ObjectId | string })._id,
          title: recipe.title,
          portionsToCook:
            explicit !== undefined &&
            Number.isInteger(explicit) &&
            explicit >= 1 &&
            explicit <= 8
              ? explicit
              : householdSize !== undefined &&
                  householdSize !== null &&
                  Number.isInteger(householdSize) &&
                  householdSize >= 1 &&
                  householdSize <= 8
                ? householdSize
                : recipe.servings,
        });
      }
    }
  }
  return out;
}
