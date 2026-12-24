import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export interface NutritionChartDay {
  day: string;
  Calories: number;
  Protein: number;
  Carbs: number;
  Fat: number;
}

/** Recharts-heavy section, lazy-loaded by NutritionPage. */
export function NutritionCharts({ chartData }: { chartData: NutritionChartDay[] }) {
  return (
    <>
      <section className="rounded-2xl border border-line bg-card p-5 shadow-soft">
        <h2 className="font-serif text-lg font-semibold text-ink">Calories per day (kcal)</h2>
        <div className="mt-3 h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e5dfd3" />
              <XAxis dataKey="day" tick={{ fontSize: 12 }} />
              <YAxis tick={{ fontSize: 12 }} />
              <Tooltip formatter={(value: number, name: string) => [`${value} ${name === 'Calories' ? 'kcal' : 'g'}`, name]} />
              <Bar dataKey="Calories" fill="#a85638" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </section>

      <section className="rounded-2xl border border-line bg-card p-5 shadow-soft">
        <h2 className="font-serif text-lg font-semibold text-ink">Protein, carbs, and fat per day (g)</h2>
        <div className="mt-3 h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e5dfd3" />
              <XAxis dataKey="day" tick={{ fontSize: 12 }} />
              <YAxis tick={{ fontSize: 12 }} />
              <Tooltip formatter={(value: number, name: string) => [`${value} ${name === 'Calories' ? 'kcal' : 'g'}`, name]} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar dataKey="Protein" stackId="m" fill="#5f7752" />
              <Bar dataKey="Carbs" stackId="m" fill="#cc8662" />
              <Bar dataKey="Fat" stackId="m" fill="#6e3520" />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </section>
    </>
  );
}
