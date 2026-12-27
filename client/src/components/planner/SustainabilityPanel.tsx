import { useEffect, useState } from 'react';
import type { SustainabilitySummary } from '@/hooks/useAiPlanner';
import {
  SUSTAINABILITY_CURRENCIES,
  SUSTAINABILITY_HISTORY_SHOWN_WEEKS,
  formatSustainabilityCost,
  loadSustainabilityCurrency,
  loadSustainabilityHistory,
  recordSustainabilitySnapshot,
  saveSustainabilityCurrency,
  sustainabilityWeekKey,
  type SustainabilityCurrency,
  type SustainabilitySnapshot,
} from '@/lib/sustainability';
import { exchangeRateNote } from '@/lib/exchangeRates';
import { useExchangeRates } from '@/hooks/useExchangeRates';

interface Props {
  /** Aggregated footprint for the meals currently in the plan. */
  summary?: SustainabilitySummary | null;
  days?: { day: string; co2_kg: number; cost_usd: number }[];
  objective?: string;
  /** Meals in the plan, scored or not — drives the empty state. */
  mealsPlanned: number;
  isLoading?: boolean;
  /** Footprint request failed (e.g. AI service waking/unavailable). */
  isError?: boolean;
  onRetry?: () => void;
  /**
   * Start of the displayed rolling 7-day range, ISO date `YYYY-MM-DD`
   * — keys and labels the history snapshot, so it matches the days
   * shown rather than the calendar Monday. Optional: when the caller
   * doesn't pass it, the current calendar week is used.
   */
  weekStartIso?: string;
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

function ecoColor(score: number): string {
  if (score >= 0.75) return 'text-emerald-700 bg-emerald-50 ring-emerald-200';
  if (score >= 0.5) return 'text-amber-700 bg-amber-50 ring-amber-200';
  return 'text-rose-700 bg-rose-50 ring-rose-200';
}

/** "Dec 22" for a snapshot's Monday ISO date. */
function formatWeekLabel(weekIso: string): string {
  const [year = 1970, month = 1, day = 1] = weekIso.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString(
    undefined,
    { month: 'short', day: 'numeric', timeZone: 'UTC' }
  );
}

/**
 * Sustainability + cost summary for the current plan. Always rendered:
 * empty state when nothing is planned, values once meals are in.
 * Currency choice and weekly history live in this browser only
 * (localStorage), the same for guests and signed-in users.
 */
export function SustainabilityPanel({
  summary,
  days,
  objective,
  mealsPlanned,
  isLoading,
  isError,
  onRetry,
  weekStartIso,
}: Props) {
  const [currency, setCurrency] = useState<SustainabilityCurrency>(
    loadSustainabilityCurrency
  );
  const [history, setHistory] = useState<SustainabilitySnapshot[]>(
    loadSustainabilityHistory
  );

  const week = weekStartIso ?? sustainabilityWeekKey();
  const co2 = summary?.co2_kg;
  const costUsd = summary?.cost_usd;
  const meals = summary?.meals;

  // Keep this week's snapshot in step with the plan as it changes.
  useEffect(() => {
    if (co2 == null || costUsd == null || !meals) return;
    setHistory(
      recordSustainabilitySnapshot({
        week,
        co2: Math.round(co2 * 100) / 100,
        costUSD: Math.round(costUsd * 100) / 100,
        meals,
        savedAt: new Date().toISOString(),
      })
    );
  }, [week, co2, costUsd, meals]);

  const exchangeRates = useExchangeRates();
  const rateNote = exchangeRateNote(currency, exchangeRates);
  const shownHistory = history.slice(-SUSTAINABILITY_HISTORY_SHOWN_WEEKS);
  const maxCo2 = Math.max(...shownHistory.map((s) => s.co2), 0);
  const dailyCo2 = days && summary ? roundedDailyCo2(days, summary.co2_kg) : [];

  return (
    <section className="min-w-0 rounded-lg border border-line bg-card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="text-lg font-serif font-semibold text-text">
          Sustainability
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          {summary && (
            <p className="text-xs text-text-muted">
              {objective && (
                <>
                  Priority{' '}
                  <span className="font-medium text-text">{objective}</span>{' '}
                  ·{' '}
                </>
              )}
              {summary.meals} {summary.meals === 1 ? 'meal' : 'meals'}
            </p>
          )}
          <span className="flex items-center gap-2">
            <label
              htmlFor="sustainability-currency"
              className="text-xs text-text-muted"
            >
              Currency
            </label>
            <select
              id="sustainability-currency"
              value={currency}
              onChange={(e) => {
                const next = e.target.value as SustainabilityCurrency;
                setCurrency(next);
                saveSustainabilityCurrency(next);
              }}
              className="h-11 min-w-0 max-w-full rounded-full border border-line-strong bg-card px-3 text-base font-medium text-ink focus:border-brand-500 sm:text-sm focus:outline-none focus:ring-2 focus:ring-brand-200"
            >
              {SUSTAINABILITY_CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.label}
                </option>
              ))}
            </select>
          </span>
        </div>
      </div>

      {!summary ? (
        <div className="mt-3">
          <p className="text-sm text-text-muted">
            {isLoading
              ? 'Loading your plan…'
              : mealsPlanned === 0
                ? 'Nothing planned yet. Add meals to see the estimated climate impact.'
                : 'Climate impact is not available right now. Your plan is saved either way.'}
          </p>
          {mealsPlanned > 0 && !isLoading && isError && onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="mt-3 rounded border border-line bg-card px-3.5 py-2 text-xs font-semibold text-text hover:bg-canvas transition"
            >
              Try again
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-1 gap-3.5 sm:grid-cols-3">
            <Metric
              label="CO₂ climate impact"
              value={`${formatCo2Kg(summary.co2_kg)} kg`}
              subtitle="for the meals shown"
            />
            <Metric
              label="Estimated cost"
              value={formatSustainabilityCost(summary.cost_usd, currency, exchangeRates.ratesFromUsd)}
              subtitle="for the meals shown"
            />
            <div className={`min-w-0 rounded-lg p-4 ring-1 ${ecoColor(summary.eco_score)}`}>
              <p className="text-xs uppercase tracking-wide">Eco score</p>
              <p className="mt-1 whitespace-nowrap text-2xl font-semibold">
                {(summary.eco_score * 100).toFixed(0)}%
              </p>
              <p className="text-xs">0 = high impact, 100 = low impact</p>
            </div>
          </div>

          <p className="mt-3 text-xs text-text-muted">
            <span className="font-medium text-text">How this is estimated:</span>{' '}
            Each ingredient&apos;s amount as written in its recipe is scaled
            by the servings you plan to cook divided by the servings the
            recipe makes — the same scaling as grocery amounts — then
            matched to approximate CO₂ and cost values per kilogram and
            added up. Spoon and cup amounts are converted with each
            ingredient&apos;s own density (1 tbsp flour ≈ 8 g, sugar
            ≈ 13 g, oil ≈ 14 g), not one weight for everything.{' '}
            {summary.matched_percent != null &&
            summary.matched_ingredient_count != null &&
            summary.ingredient_count != null ? (
              <>
                {summary.matched_percent}% of ingredients (
                {summary.matched_ingredient_count} of{' '}
                {summary.ingredient_count}) matched sustainability data;
                the rest used a generic pantry average.{' '}
              </>
            ) : null}
            {summary.known_quantity_count != null &&
            summary.estimated_quantity_count != null &&
            summary.ingredient_count != null ? (
              <>
                {summary.known_quantity_count} of {summary.ingredient_count}{' '}
                amounts are known from the recipe
                {summary.density_estimated_count
                  ? ` (${summary.density_estimated_count} of them spoon/cup amounts converted by density)`
                  : ''}
                ; {summary.estimated_quantity_count}{' '}
                {summary.estimated_quantity_count === 1 ? 'amount is' : 'amounts are'}{' '}
                estimated because the recipe gave no usable amount (an
                assumed 100 g in the full recipe, or a typical piece
                weight for counted items, scaled the same way).{' '}
              </>
            ) : summary.fallback_ingredient_count != null &&
              summary.ingredient_count != null ? (
              summary.fallback_ingredient_count > 0 ? (
                <>
                  {summary.fallback_ingredient_count} of{' '}
                  {summary.ingredient_count} ingredients had no usable
                  amount, so an assumed amount was used for those instead:
                  100 g in the full recipe, or a typical piece weight for
                  counted items, scaled the same way.{' '}
                </>
              ) : (
                <>Every ingredient used its recipe amount. </>
              )
            ) : (
              <>
                Ingredients with no usable amount use an assumed 100 g in
                the full recipe, scaled the same way.{' '}
              </>
            )}
            The CO₂ values are rough estimates based on
            published food-emission ranges —{' '}
            <a
              href="https://doi.org/10.1126/science.aaq0216"
              target="_blank"
              rel="noreferrer"
              className="font-medium text-text underline"
            >
              Poore &amp; Nemecek (2018), Science
            </a>{' '}
            and{' '}
            <a
              href="https://ourworldindata.org/environmental-impacts-of-food"
              target="_blank"
              rel="noreferrer"
              className="font-medium text-text underline"
            >
              Our World in Data
            </a>{' '}
            — rounded to typical values per ingredient type, not exact
            measurements for your specific ingredients. It is a rough
            guide, not an exact measure. {rateNote} For item-by-item
            online U.S. reference prices with their source and date,
            see Prices on your grocery list.
          </p>

          {days && days.length > 0 && (
            <div className="mt-5">
              <h3 className="text-sm font-medium text-text">Daily breakdown</h3>
              <ul className="mt-2 divide-y divide-line text-sm">
                {days.map((d, dayIndex) => (
                  <li key={d.day} className="flex items-center justify-between gap-3 py-2.5">
                    <span className="capitalize text-text">{d.day}</span>
                    <span className="text-xs font-mono text-text-muted">
                      {formatCo2Kg(dailyCo2[dayIndex] ?? d.co2_kg)} kg CO₂ ·{' '}
                      {formatSustainabilityCost(d.cost_usd, currency, exchangeRates.ratesFromUsd)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      {shownHistory.length > 0 && (
        <div className="mt-5">
          <h3 className="text-sm font-medium text-text">
            7-day history{' '}
            <span className="font-normal text-text-muted">
              (saved in this browser only)
            </span>
          </h3>
          <ul className="mt-3 space-y-2.5 text-sm">
            {shownHistory.map((s) => (
              <li key={s.week} className="flex items-center gap-3">
                <span className="w-28 shrink-0 text-text">
                  From {formatWeekLabel(s.week)}
                  {s.week === week && (
                    <span className="text-xs text-text-muted"> · shown</span>
                  )}
                </span>
                <span
                  aria-hidden="true"
                  className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-gray-100"
                >
                  <span
                    className="block h-full rounded-full bg-emerald-500"
                    style={{
                      width: `${maxCo2 > 0 ? Math.max((s.co2 / maxCo2) * 100, 2) : 0}%`,
                    }}
                  />
                </span>
                <span className="shrink-0 text-xs font-mono text-text-muted">
                  {formatCo2Kg(s.co2)} kg CO₂ ·{' '}
                  {formatSustainabilityCost(s.costUSD, currency, exchangeRates.ratesFromUsd)} · {s.meals}{' '}
                  {s.meals === 1 ? 'meal' : 'meals'}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function Metric({
  label,
  value,
  subtitle,
}: {
  label: string;
  value: string;
  subtitle?: string;
}) {
  return (
    <div className="min-w-0 rounded-lg bg-gray-50 p-4 ring-1 ring-gray-200">
      <p className="text-xs uppercase tracking-wide text-gray-500">{label}</p>
      <p className="mt-1 whitespace-nowrap text-2xl font-semibold text-gray-900">{value}</p>
      {subtitle && <p className="text-xs text-gray-500">{subtitle}</p>}
    </div>
  );
}
