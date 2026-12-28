import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SustainabilityPanel } from '@/components/planner/SustainabilityPanel';
import {
  SUSTAINABILITY_CURRENCY_STORAGE_KEY,
  formatCo2Kg,
  loadSustainabilityHistory,
  recordSustainabilitySnapshot,
  roundedDailyCo2,
} from '@/lib/sustainability';

const summary = { co2_kg: 4.0, cost_usd: 9.0, eco_score: 0.73, meals: 3 };
const days = [
  { day: 'Monday', co2_kg: 3.0, cost_usd: 6.5 },
  { day: 'Tuesday', co2_kg: 1.0, cost_usd: 2.5 },
];

describe('SustainabilityPanel', () => {
  beforeEach(() => localStorage.clear());

  it('shows sources for the estimates', () => {
    render(
      <SustainabilityPanel summary={summary} days={days} mealsPlanned={3} />
    );
    expect(screen.getByText(/how this is estimated/i)).toBeInTheDocument();
    expect(screen.getByText(/approximate/i)).toBeInTheDocument();
    const poore = screen.getByRole('link', {
      name: /poore & nemecek \(2018\), science/i,
    });
    expect(poore).toHaveAttribute(
      'href',
      'https://doi.org/10.1126/science.aaq0216'
    );
    const owid = screen.getByRole('link', { name: /our world in data/i });
    expect(owid).toHaveAttribute(
      'href',
      'https://ourworldindata.org/environmental-impacts-of-food'
    );
  });

  it('converts cost figures when the currency changes and persists it', async () => {
    const user = userEvent.setup();
    render(
      <SustainabilityPanel summary={summary} days={days} mealsPlanned={3} />
    );
    expect(screen.getByText('$9.00')).toBeInTheDocument();
    expect(screen.getByText(/\$6\.50/)).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText(/currency/i), 'NPR');
    expect(screen.getByText('Rs 1,197')).toBeInTheDocument();
    // Daily breakdown converts too: $6.50 × 133 = Rs 865 (rounded).
    expect(screen.getByText(/Rs 865/)).toBeInTheDocument();
    expect(
      screen.getByText(/1 USD ≈ 133 NPR.*built-in approximate rate.*24 Dec 2026.*not a live/i)
    ).toBeInTheDocument();
    expect(localStorage.getItem(SUSTAINABILITY_CURRENCY_STORAGE_KEY)).toBe(
      'NPR'
    );

    await user.selectOptions(screen.getByLabelText(/currency/i), 'EUR');
    expect(screen.getByText('€8.28')).toBeInTheDocument();
  });

  it('restores the saved currency on mount', () => {
    localStorage.setItem(SUSTAINABILITY_CURRENCY_STORAGE_KEY, 'EUR');
    render(<SustainabilityPanel summary={summary} mealsPlanned={3} />);
    expect(screen.getByText('€8.28')).toBeInTheDocument();
    expect(screen.getByLabelText(/currency/i)).toHaveValue('EUR');
  });

  it('records the current week and shows the trend', () => {
    recordSustainabilitySnapshot({
      week: '2026-12-14',
      co2: 6,
      costUSD: 12,
      meals: 5,
      savedAt: '2026-12-14T00:00:00.000Z',
    });
    render(
      <SustainabilityPanel
        summary={summary}
        mealsPlanned={3}
        weekStartIso="2026-12-21"
      />
    );
    expect(
      screen.getByText(/7-day history/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/saved in this browser only/i)).toBeInTheDocument();
    expect(screen.getByText(/From Dec 14/)).toBeInTheDocument();
    expect(screen.getByText(/From Dec 21/)).toBeInTheDocument();
    expect(screen.getByText(/· shown/)).toBeInTheDocument();
    expect(screen.getByText(/6\.0 kg CO₂ · \$12\.00 · 5 meals/)).toBeInTheDocument();

    const history = loadSustainabilityHistory();
    expect(history.map((s) => s.week)).toEqual(['2026-12-14', '2026-12-21']);
    expect(history[1]).toMatchObject({ co2: 4, costUSD: 9, meals: 3 });
    expect(history[1]?.savedAt).toBeTruthy();
  });

  it('history shows the same rounded value as the summary (no double rounding)', () => {
    render(
      <SustainabilityPanel
        summary={{ co2_kg: 7.649, cost_usd: 9.104, eco_score: 0.7, meals: 1 }}
        mealsPlanned={1}
        weekStartIso="2026-12-21"
      />
    );
    // Summary and history both 7.6, never history 7.7 from 7.65.
    expect(screen.getAllByText(/7\.6 kg/).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText(/7\.7 kg/)).not.toBeInTheDocument();
    expect(loadSustainabilityHistory()[0]?.co2).toBe(7.649);
  });

  it('updates the current week snapshot when values change', () => {
    const { rerender } = render(
      <SustainabilityPanel
        summary={summary}
        mealsPlanned={3}
        weekStartIso="2026-12-21"
      />
    );
    rerender(
      <SustainabilityPanel
        summary={{ co2_kg: 2.5, cost_usd: 5, eco_score: 0.8, meals: 2 }}
        mealsPlanned={2}
        weekStartIso="2026-12-21"
      />
    );
    const history = loadSustainabilityHistory();
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ co2: 2.5, costUSD: 5, meals: 2 });
  });

  it('shows past history even with nothing planned, records nothing', () => {
    recordSustainabilitySnapshot({
      week: '2026-12-14',
      co2: 6,
      costUSD: 12,
      meals: 5,
      savedAt: '2026-12-14T00:00:00.000Z',
    });
    render(<SustainabilityPanel summary={null} mealsPlanned={0} />);
    expect(screen.getByText(/nothing planned yet/i)).toBeInTheDocument();
    expect(screen.getByText(/From Dec 14/)).toBeInTheDocument();
    expect(loadSustainabilityHistory()).toHaveLength(1);
  });
  it('labels how many ingredients used an assumed amount', () => {
    render(
      <SustainabilityPanel
        summary={{
          ...summary,
          ingredient_count: 8,
          fallback_ingredient_count: 3,
        }}
        mealsPlanned={3}
        weekStartIso="2026-12-23"
      />
    );
    expect(
      screen.getByText(/3 of 8 ingredients had no usable amount/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/assumed amount was used/i)).toBeInTheDocument();
    expect(
      screen.getByText(/scaled by the servings you plan to cook/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/assuming about 100 g per ingredient/i)).not.toBeInTheDocument();
  });

  it('shows matched share and known vs estimated amounts with density note', () => {
    render(
      <SustainabilityPanel
        summary={{
          ...summary,
          ingredient_count: 8,
          fallback_ingredient_count: 2,
          matched_ingredient_count: 6,
          matched_percent: 75,
          known_quantity_count: 6,
          estimated_quantity_count: 2,
          density_estimated_count: 3,
        }}
        mealsPlanned={3}
        weekStartIso="2026-12-23"
      />
    );
    expect(
      screen.getByText(/75% of ingredients \(6 of 8\) matched sustainability data/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/6 of 8 amounts are known from the recipe/i)).toBeInTheDocument();
    expect(
      screen.getByText(/3 of them spoon\/cup amounts converted by density/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/2 amounts are estimated/i)).toBeInTheDocument();
    expect(screen.getByText(/1 tbsp flour ≈ 8 g, sugar ≈ 13 g, oil ≈ 14 g/i)).toBeInTheDocument();
    expect(screen.queryByText(/1 tbsp ≈ 15 g/i)).not.toBeInTheDocument();
  });

  it('says when every ingredient used its recipe amount', () => {
    render(
      <SustainabilityPanel
        summary={{ ...summary, ingredient_count: 5, fallback_ingredient_count: 0 }}
        mealsPlanned={3}
        weekStartIso="2026-12-23"
      />
    );
    expect(
      screen.getByText(/every ingredient used its recipe amount/i)
    ).toBeInTheDocument();
  });
});

describe('sustainability rounding and loading', () => {
  beforeEach(() => localStorage.clear());
  it('rounds 7.65 up consistently and daily values sum to total', () => {
    expect(formatCo2Kg(7.65)).toBe('7.7');
    const daily = roundedDailyCo2(
      [{ co2_kg: 3.85 }, { co2_kg: 3.8 }],
      7.65
    );
    expect(daily.reduce((a, b) => a + b, 0)).toBeCloseTo(7.7);
  });
  it('shows loading, not empty, while plan loads', () => {
    render(<SustainabilityPanel summary={null} mealsPlanned={0} isLoading />);
    expect(screen.getByText(/loading your plan/i)).toBeInTheDocument();
    expect(screen.queryByText(/nothing planned yet/i)).not.toBeInTheDocument();
  });
});
