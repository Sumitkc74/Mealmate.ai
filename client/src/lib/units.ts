/**
 * Single source for client unit tables.
 *
 * Two volume conventions exist on purpose and must not be conflated:
 * - Kitchen measures (pantry/grocery math, spoonable display):
 *   1 cup = 240 ml, 1 tbsp = 15 ml, 1 tsp = 5 ml — round numbers so
 *   grocery/pantry amounts merge cleanly (15 ml reads back as 1 tbsp).
 * - Exact US measures (metric/imperial display conversion):
 *   1 cup = 236.588 ml, 1 tbsp = 14.787 ml, 1 tsp = 4.929 ml.
 * Weight is exact in both (1 oz = 28.3495 g, 1 lb = 453.592 g).
 *
 * ingredientMatch, guestPlan and unitConversion import from here; do
 * not copy these tables into a new module. The server mirrors the
 * kitchen table (server/src/utils/groceryAggregator.ts) because it
 * cannot import client code — keep the kitchen values in sync.
 */

export type UnitKind = 'weight' | 'volume';

/** Kitchen volume aliases → ml per unit. */
export const KITCHEN_VOLUME_TO_ML: Record<string, number> = {
  ml: 1,
  mls: 1,
  milliliter: 1,
  milliliters: 1,
  millilitre: 1,
  millilitres: 1,
  l: 1000,
  ltr: 1000,
  ltrs: 1000,
  liter: 1000,
  liters: 1000,
  litre: 1000,
  litres: 1000,
  cup: 240,
  cups: 240,
  tbsp: 15,
  tbs: 15,
  tbsps: 15,
  tablespoon: 15,
  tablespoons: 15,
  tsp: 5,
  tsps: 5,
  teaspoon: 5,
  teaspoons: 5,
  'fl oz': 29.5735,
  floz: 29.5735,
  'fluid ounce': 29.5735,
  'fluid ounces': 29.5735,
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

/** Weight aliases → grams per unit (exact, shared by both conventions). */
export const WEIGHT_TO_G: Record<string, number> = {
  g: 1,
  gm: 1,
  gms: 1,
  gram: 1,
  grams: 1,
  gramme: 1,
  grammes: 1,
  kg: 1000,
  kgs: 1000,
  kilogram: 1000,
  kilograms: 1000,
  oz: 28.3495,
  ozs: 28.3495,
  ounce: 28.3495,
  ounces: 28.3495,
  lb: 453.592,
  lbs: 453.592,
  pound: 453.592,
  pounds: 453.592,
};

/** Kitchen-convertible unit → base (ml/g) factor, for pantry/grocery math. */
export const KITCHEN_UNIT_TO_BASE: Record<
  string,
  { base: 'ml' | 'g'; mul: number }
> = {
  ...Object.fromEntries(
    Object.entries(KITCHEN_VOLUME_TO_ML).map(([u, mul]) => [
      u,
      { base: 'ml' as const, mul },
    ])
  ),
  ...Object.fromEntries(
    Object.entries(WEIGHT_TO_G).map(([u, mul]) => [
      u,
      { base: 'g' as const, mul },
    ])
  ),
};

/**
 * Exact-measure table for metric/imperial display conversion:
 * alias → [kind, base units (g or ml) per 1 unit]. Only the spoon/cup
 * rows differ from the kitchen table (see header).
 */
export const EXACT_UNITS: Record<string, [UnitKind, number]> = {
  g: ['weight', 1],
  gram: ['weight', 1],
  grams: ['weight', 1],
  kg: ['weight', 1000],
  kilogram: ['weight', 1000],
  kilograms: ['weight', 1000],
  oz: ['weight', 28.3495],
  ounce: ['weight', 28.3495],
  ounces: ['weight', 28.3495],
  lb: ['weight', 453.592],
  lbs: ['weight', 453.592],
  pound: ['weight', 453.592],
  pounds: ['weight', 453.592],
  ml: ['volume', 1],
  milliliter: ['volume', 1],
  milliliters: ['volume', 1],
  millilitre: ['volume', 1],
  millilitres: ['volume', 1],
  l: ['volume', 1000],
  liter: ['volume', 1000],
  liters: ['volume', 1000],
  litre: ['volume', 1000],
  litres: ['volume', 1000],
  'fl oz': ['volume', 29.5735],
  'fluid ounce': ['volume', 29.5735],
  'fluid ounces': ['volume', 29.5735],
  cup: ['volume', 236.588],
  cups: ['volume', 236.588],
  tbsp: ['volume', 14.787],
  tablespoon: ['volume', 14.787],
  tablespoons: ['volume', 14.787],
  tsp: ['volume', 4.929],
  teaspoon: ['volume', 4.929],
  teaspoons: ['volume', 4.929],
};
