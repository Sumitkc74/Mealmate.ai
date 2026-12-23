import { formatQuantity } from '@/lib/recipeScaler';

/**
 * Metric/imperial conversion for ingredient quantities on the recipe
 * page. Only weight and volume units convert; counts and vague units
 * (pcs, cloves, pinch, can…) are shown as written.
 */

export type UnitSystem = 'metric' | 'imperial';

export const UNIT_SYSTEM_STORAGE_KEY = 'mealmate.unitSystem';

export function loadUnitSystem(): UnitSystem {
  try {
    return localStorage.getItem(UNIT_SYSTEM_STORAGE_KEY) === 'imperial'
      ? 'imperial'
      : 'metric';
  } catch {
    return 'metric';
  }
}

export function saveUnitSystem(system: UnitSystem): void {
  try {
    localStorage.setItem(UNIT_SYSTEM_STORAGE_KEY, system);
  } catch {
    // Storage unavailable (private mode, quota) — the toggle still
    // works for this visit.
  }
}

type UnitKind = 'weight' | 'volume';

/** Unit aliases → [kind, amount in base units (g or ml) per 1 unit]. */
const UNITS: Record<string, [UnitKind, number]> = {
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

function roundMetric(value: number): number {
  if (value >= 100) return Math.round(value / 5) * 5;
  if (value >= 10) return Math.round(value);
  return Math.round(value * 10) / 10;
}

export interface ConvertedQuantity {
  quantity?: number;
  unit?: string;
}

/**
 * Convert a quantity into the chosen system. Already-metric values in
 * metric mode (and imperial in imperial mode) keep their unit, apart
 * from large metric amounts stepping up (1000 g → 1 kg, 1000 ml → 1 l)
 * and small imperial weights staying in oz.
 */
export function convertQuantity(
  quantity: number | undefined | null,
  unit: string | undefined | null,
  system: UnitSystem
): ConvertedQuantity {
  if (quantity == null || !unit) {
    return { quantity: quantity ?? undefined, unit: unit ?? undefined };
  }
  const entry = UNITS[unit.trim().toLowerCase()];
  if (!entry) return { quantity, unit };
  const [kind, perUnit] = entry;
  const base = quantity * perUnit; // grams or millilitres

  if (system === 'metric') {
    if (kind === 'weight') {
      return base >= 1000
        ? { quantity: Math.round((base / 1000) * 100) / 100, unit: 'kg' }
        : { quantity: roundMetric(base), unit: 'g' };
    }
    return base >= 1000
      ? { quantity: Math.round((base / 1000) * 100) / 100, unit: 'l' }
      : { quantity: roundMetric(base), unit: 'ml' };
  }

  // Imperial.
  if (kind === 'weight') {
    const oz = base / 28.3495;
    return oz >= 16
      ? { quantity: Math.round((oz / 16) * 100) / 100, unit: 'lb' }
      : { quantity: Math.round(oz * 10) / 10, unit: 'oz' };
  }
  const cups = base / 236.588;
  if (cups >= 0.25) {
    return { quantity: Math.round(cups * 100) / 100, unit: cups > 1 ? 'cups' : 'cup' };
  }
  const tbsp = base / 14.787;
  if (tbsp >= 1) {
    return { quantity: Math.round(tbsp * 10) / 10, unit: 'tbsp' };
  }
  return { quantity: Math.round((base / 4.929) * 10) / 10, unit: 'tsp' };
}

/** Display string like "200 g", "7.1 oz" or "1 1/2 cups". */
export function formatConvertedQuantity(
  quantity: number | undefined | null,
  unit: string | undefined | null,
  system: UnitSystem
): string {
  const converted = convertQuantity(quantity, unit, system);
  const amount =
    system === 'imperial'
      ? formatQuantity(converted.quantity)
      : converted.quantity == null
        ? ''
        : String(converted.quantity);
  return [amount, converted.unit].filter(Boolean).join(' ');
}
