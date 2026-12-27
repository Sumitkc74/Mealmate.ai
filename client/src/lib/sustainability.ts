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
  /** Date this built-in rate took effect in the app (ISO YYYY-MM-DD). */
  rateEffectiveDate: string;
  /** Where the rate comes from, in plain English for the UI. */
  rateSource: string;
  /** Regional-pricing caveat shown with converted amounts. */
  regionalNote: string;
  decimals: number;
}

/**
 * Static approximate conversion rates, fixed in code on purpose: the
 * underlying cost is itself a rough estimate, so a live rate would
 * imply false precision. The panel labels these as approximate.
 *
 * The rates are MealMate's own built-in approximations — not a bank
 * or live market rate — and each carries the date it took effect in
 * the app so the UI can show "1 USD ≈ 133 NPR, built-in rate from
 * 24 Dec 2026" instead of an undated number. When a rate is changed,
 * update its effective date with it.
 */
export const STATIC_RATE_SOURCE =
  "MealMate's built-in approximate rate (set in the app, not a bank or live market rate)";
export const STATIC_RATE_EFFECTIVE_DATE = '2026-12-24';
export const SUSTAINABILITY_CURRENCIES: CurrencyInfo[] = [
  {
    code: 'USD', label: 'USD ($)', symbol: '$', rateFromUsd: 1, decimals: 2,
    rateEffectiveDate: STATIC_RATE_EFFECTIVE_DATE, rateSource: STATIC_RATE_SOURCE,
    regionalNote: 'Costs use approximate US prices; your local prices may differ.',
  },
  {
    code: 'NPR', label: 'NPR (Rs)', symbol: 'Rs ', rateFromUsd: 133, decimals: 0,
    rateEffectiveDate: STATIC_RATE_EFFECTIVE_DATE, rateSource: STATIC_RATE_SOURCE,
    regionalNote:
      'This is the approximate US cost converted to rupees, not a Nepal price estimate — local prices are often lower.',
  },
  {
    code: 'EUR', label: 'EUR (€)', symbol: '€', rateFromUsd: 0.92, decimals: 2,
    rateEffectiveDate: STATIC_RATE_EFFECTIVE_DATE, rateSource: STATIC_RATE_SOURCE,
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

/**
 * Convert a USD amount. Uses live rates when the caller passes them
 * (see lib/exchangeRates.ts); otherwise the static approximate rate.
 */
export function convertFromUsd(
  amountUsd: number,
  code: SustainabilityCurrency,
  ratesFromUsd?: Record<SustainabilityCurrency, number>
): number {
  return amountUsd * (ratesFromUsd?.[code] ?? currencyInfo(code).rateFromUsd);
}

/** "$9.00", "Rs 1,197", "€8.28" — symbol + grouped amount. */
export function formatSustainabilityCost(
  amountUsd: number,
  code: SustainabilityCurrency,
  ratesFromUsd?: Record<SustainabilityCurrency, number>
): string {
  const info = currencyInfo(code);
  const amount = convertFromUsd(amountUsd, code, ratesFromUsd).toLocaleString('en-US', {
    minimumFractionDigits: info.decimals,
    maximumFractionDigits: info.decimals,
  });
  return `${info.symbol}${amount}`;
}

const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/** "2026-12-24" -> "24 Dec 2026" (no timezone shifting). */
export function formatRateEffectiveDate(isoDate: string): string {
  const [year, month, day] = isoDate.split('-').map(Number);
  if (!year || !month || !day || month < 1 || month > 12) return isoDate;
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

/**
 * "Converted at 1 USD ≈ 133 NPR — MealMate's built-in approximate
 * rate from 24 Dec 2026, not a live exchange rate. …" For USD itself
 * there is no conversion, so only the regional note is returned.
 */
export function staticRateNote(
  code: SustainabilityCurrency,
  options?: { includeRegionalNote?: boolean }
): string {
  const info = currencyInfo(code);
  if (code === 'USD') return info.regionalNote;
  const note =
    `Converted at 1 USD ≈ ${info.rateFromUsd} ${code} — ` +
    `${info.rateSource}, from ${formatRateEffectiveDate(info.rateEffectiveDate)}, ` +
    `not a live exchange rate.`;
  // The grocery page converts the user's own entered prices, where
  // the sustainability regional-pricing caveat would not make sense.
  return options?.includeRegionalNote === false
    ? note
    : `${note} ${info.regionalNote}`;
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

/** Half-up 1-decimal kg, so 7.65 shows 7.7 everywhere (not float 7.6). */
export function formatCo2Kg(value: number): string {
  return (Math.round((value + 1e-9) * 10) / 10).toFixed(1);
}

/**
 * Daily values rounded to 1 decimal that sum to the rounded total
 * (largest-remainder), so the breakdown never reads 7.6 under a 7.7 total.
 */
export function roundedDailyCo2(
  days: { co2_kg: number }[],
  total: number
): number[] {
  const target = Math.round((total + 1e-9) * 10);
  const floors = days.map((d) => Math.floor(d.co2_kg * 10 + 1e-9));
  let remainder = target - floors.reduce((a, b) => a + b, 0);
  const order = days
    .map((d, i) => ({ i, frac: d.co2_kg * 10 - floors[i]! }))
    .sort((a, b) => b.frac - a.frac);
  const out = [...floors];
  for (const { i } of order) {
    if (remainder <= 0) break;
    out[i]! += 1;
    remainder -= 1;
  }
  return out.map((v) => v / 10);
}
