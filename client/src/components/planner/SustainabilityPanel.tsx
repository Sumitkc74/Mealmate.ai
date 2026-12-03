import type { SustainabilitySummary } from '@/hooks/useAiPlanner';

interface Props {
  /** Aggregated footprint for the meals currently in the plan. */
  summary?: SustainabilitySummary | null;
  days?: { day: string; co2_kg: number; cost_usd: number }[];
  objective?: string;
  /** Meals in the plan, scored or not — drives the empty state. */
  mealsPlanned: number;
  isLoading?: boolean;
}

function ecoColor(score: number): string {
  if (score >= 0.75) return 'text-emerald-700 bg-emerald-50 ring-emerald-200';
  if (score >= 0.5) return 'text-amber-700 bg-amber-50 ring-amber-200';
  return 'text-rose-700 bg-rose-50 ring-rose-200';
}

/**
 * Sustainability + cost summary for the current plan. Always rendered:
 * empty state when nothing is planned, values once meals are in.
 */
export function SustainabilityPanel({
  summary,
  days,
  objective,
  mealsPlanned,
  isLoading,
}: Props) {
  return (
    <section className="min-w-0 rounded-lg border border-line bg-card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-serif font-semibold text-text">
          Sustainability
        </h2>
        {summary && (
          <p className="text-xs text-text-muted">
            {objective && (
              <>
                Objective{' '}
                <span className="font-medium text-text">{objective}</span> ·{' '}
              </>
            )}
            {summary.meals} meals
          </p>
        )}
      </div>

      {!summary ? (
        <p className="mt-3 text-sm text-text-muted">
          {mealsPlanned === 0
            ? 'Nothing planned yet — add meals to see your footprint.'
            : isLoading
              ? 'Working out your footprint…'
              : 'Footprint unavailable right now.'}
        </p>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Metric
              label="CO₂ footprint"
              value={`${summary.co2_kg.toFixed(1)} kg`}
              subtitle="per week"
            />
            <Metric
              label="Estimated cost"
              value={`$${summary.cost_usd.toFixed(2)}`}
              subtitle="per week"
            />
            <div className={`min-w-0 rounded-lg p-3 ring-1 ${ecoColor(summary.eco_score)}`}>
              <p className="text-xs uppercase tracking-wide">Eco score</p>
              <p className="mt-1 whitespace-nowrap text-2xl font-semibold">
                {(summary.eco_score * 100).toFixed(0)}%
              </p>
              <p className="text-xs">0 = high impact, 100 = low impact</p>
            </div>
          </div>

          {days && days.length > 0 && (
            <div className="mt-5">
              <h3 className="text-sm font-medium text-text">Daily breakdown</h3>
              <ul className="mt-2 divide-y divide-line text-sm">
                {days.map((d) => (
                  <li key={d.day} className="flex items-center justify-between py-1.5">
                    <span className="capitalize text-text">{d.day}</span>
                    <span className="text-xs font-mono text-text-muted">
                      {d.co2_kg.toFixed(1)} kg CO₂ · ${d.cost_usd.toFixed(2)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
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
    <div className="min-w-0 rounded-lg bg-gray-50 p-3 ring-1 ring-gray-200">
      <p className="text-xs uppercase tracking-wide text-gray-500">{label}</p>
      <p className="mt-1 whitespace-nowrap text-2xl font-semibold text-gray-900">{value}</p>
      {subtitle && <p className="text-xs text-gray-500">{subtitle}</p>}
    </div>
  );
}
