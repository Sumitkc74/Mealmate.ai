import { startOfWeekMondayUTC, toIsoDate } from '@/lib/week';

/**
 * Display helpers for the planner Sustainability panel: currency
 * conversion and the this-browser weekly history.
 *
 * The footprint itself (CO₂ kg, cost in USD) comes from the AI
 * service's ingredient lookup table — approximate per-kilogram values
 * based on published food-emission ranges (Poore & Nemecek 2018,
 * Science; Our World in Data), not exact per-ingredient measurements.
 * Everything here only re-presents those estimates.
 */

// ---------------------------------------------------------------------------
// Currency
// ---------------------------------------------------------------------------

export type SustainabilityCurrency = 'USD' | 'NPR' | 'EUR';

export interface CurrencyInfo {
  code: SustainabilityCurrency;
  label: string;
  symbol: string;
  /** Static, approximate units per 1 USD. NOT a live exchange rate. */
  rateFromUsd: number;
  /** Regional-pricing caveat shown with converted amounts. */
  regionalNote: string;
  decimals: number;
}

/**
 * Static approximate conversion rates, fixed in code on purpose: the
 * underlying cost is itself a rough estimate, so a live rate would
 * imply false precision. The panel labels these as approximate.
 */
export const SUSTAINABILITY_CURRENCIES: CurrencyInfo[] = [
  {
    code: 'USD', label: 'USD ($)', symbol: '$', rateFromUsd: 1, decimals: 2,
    regionalNote: 'Costs use approximate US prices; your local prices may differ.',
  },
  {
    code: 'NPR', label: 'NPR (Rs)', symbol: 'Rs ', rateFromUsd: 133, decimals: 0,
    regionalNote:
      'This is the approximate US cost converted to rupees, not a Nepal price estimate — local prices are often lower.',
  },
  {
    code: 'EUR', label: 'EUR (€)', symbol: '€', rateFromUsd: 0.92, decimals: 2,
    regionalNote:
      'This is the approximate US cost converted to euros, not a European price estimate — local prices vary by country.',
  },
];

export const SUSTAINABILITY_CURRENCY_STORAGE_KEY =
  'mealmate.sustainabilityCurrency';

export function currencyInfo(code: SustainabilityCurrency): CurrencyInfo {
  const found = SUSTAINABILITY_CURRENCIES.find((c) => c.code === code);
  if (found) return found;
  // Unreachable: every SustainabilityCurrency is in the table above.
  return SUSTAINABILITY_CURRENCIES[0]!;
}

export function loadSustainabilityCurrency(): SustainabilityCurrency {
  try {
    const saved = localStorage.getItem(SUSTAINABILITY_CURRENCY_STORAGE_KEY);
    return saved === 'NPR' || saved === 'EUR' ? saved : 'USD';
  } catch {
    return 'USD';
  }
}

export function saveSustainabilityCurrency(code: SustainabilityCurrency): void {
  try {
    localStorage.setItem(SUSTAINABILITY_CURRENCY_STORAGE_KEY, code);
  } catch {
    // Storage unavailable (private mode, quota) — the choice still
    // applies for this visit.
  }
}

/** Convert a USD amount at the static approximate rate. */
export function convertFromUsd(
  amountUsd: number,
  code: SustainabilityCurrency
): number {
  return amountUsd * currencyInfo(code).rateFromUsd;
}

/** "$9.00", "Rs 1,197", "€8.28" — symbol + grouped amount. */
export function formatSustainabilityCost(
  amountUsd: number,
  code: SustainabilityCurrency
): string {
  const info = currencyInfo(code);
  const amount = convertFromUsd(amountUsd, code).toLocaleString('en-US', {
    minimumFractionDigits: info.decimals,
    maximumFractionDigits: info.decimals,
  });
  return `${info.symbol}${amount}`;
}

/** "1 USD ≈ 133 NPR (approximate, not live)" — null for USD itself. */
export function staticRateNote(code: SustainabilityCurrency): string {
  const info = currencyInfo(code);
  if (code === 'USD') return info.regionalNote;
  return `Converted at a static rate of 1 USD ≈ ${info.rateFromUsd} ${code} — approximate, not a live exchange rate. ${info.regionalNote}`;
}

// ---------------------------------------------------------------------------
// Weekly history (this browser only)
// ---------------------------------------------------------------------------

export interface SustainabilitySnapshot {
  /**
   * Start of the displayed rolling 7-day range, ISO date `YYYY-MM-DD`
   * (older snapshots were keyed by calendar Monday).
   */
  week: string;
  co2: number;
  costUSD: number;
  meals: number;
  /** ISO timestamp of the last update to this week's snapshot. */
  savedAt: string;
}

export const SUSTAINABILITY_HISTORY_STORAGE_KEY =
  'mealmate.sustainabilityHistory.v1';

/** Keep at most a year of weeks; the panel shows the last 8. */
export const SUSTAINABILITY_HISTORY_MAX_WEEKS = 52;
export const SUSTAINABILITY_HISTORY_SHOWN_WEEKS = 8;

/** Week key (Monday ISO date) for a date, in local time. */
export function sustainabilityWeekKey(date: Date = new Date()): string {
  return toIsoDate(startOfWeekMondayUTC(date));
}

function isSnapshot(value: unknown): value is SustainabilitySnapshot {
  if (!value || typeof value !== 'object') return false;
  const s = value as Record<string, unknown>;
  return (
    typeof s.week === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(s.week) &&
    typeof s.co2 === 'number' &&
    Number.isFinite(s.co2) &&
    s.co2 >= 0 &&
    typeof s.costUSD === 'number' &&
    Number.isFinite(s.costUSD) &&
    s.costUSD >= 0 &&
    typeof s.meals === 'number' &&
    Number.isFinite(s.meals) &&
    s.meals >= 0 &&
    typeof s.savedAt === 'string'
  );
}

/** Snapshots sorted oldest → newest; [] when nothing/invalid stored. */
export function loadSustainabilityHistory(): SustainabilitySnapshot[] {
  try {
    const raw = localStorage.getItem(SUSTAINABILITY_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const byWeek = new Map<string, SustainabilitySnapshot>();
    for (const entry of parsed) {
      if (isSnapshot(entry)) byWeek.set(entry.week, entry);
    }
    return [...byWeek.values()]
      .sort((a, b) => a.week.localeCompare(b.week))
      .slice(-SUSTAINABILITY_HISTORY_MAX_WEEKS);
  } catch {
    return [];
  }
}

/**
 * Insert or replace the snapshot for its week. Returns the same array
 * reference when nothing changed, so callers can skip re-rendering.
 */
export function upsertSustainabilitySnapshot(
  history: SustainabilitySnapshot[],
  snapshot: SustainabilitySnapshot
): SustainabilitySnapshot[] {
  const existing = history.find((s) => s.week === snapshot.week);
  if (
    existing &&
    existing.co2 === snapshot.co2 &&
    existing.costUSD === snapshot.costUSD &&
    existing.meals === snapshot.meals
  ) {
    return history;
  }
  return [...history.filter((s) => s.week !== snapshot.week), snapshot]
    .sort((a, b) => a.week.localeCompare(b.week))
    .slice(-SUSTAINABILITY_HISTORY_MAX_WEEKS);
}

/**
 * Record (or update) a week's snapshot in localStorage and return the
 * full history. Same for guests and signed-in users: local only,
 * never sent to the server.
 */
export function recordSustainabilitySnapshot(
  snapshot: SustainabilitySnapshot
): SustainabilitySnapshot[] {
  const history = loadSustainabilityHistory();
  const next = upsertSustainabilitySnapshot(history, snapshot);
  if (next !== history) {
    try {
      localStorage.setItem(
        SUSTAINABILITY_HISTORY_STORAGE_KEY,
        JSON.stringify(next)
      );
    } catch {
      // Storage unavailable — history just won't persist this visit.
    }
  }
  return next;
}
