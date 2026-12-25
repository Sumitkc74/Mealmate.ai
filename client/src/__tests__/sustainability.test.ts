import { describe, it, expect, beforeEach } from 'vitest';
import {
  SUSTAINABILITY_CURRENCY_STORAGE_KEY,
  SUSTAINABILITY_HISTORY_STORAGE_KEY,
  convertFromUsd,
  formatSustainabilityCost,
  loadSustainabilityCurrency,
  loadSustainabilityHistory,
  recordSustainabilitySnapshot,
  saveSustainabilityCurrency,
  staticRateNote,
  sustainabilityWeekKey,
  upsertSustainabilitySnapshot,
  type SustainabilitySnapshot,
} from '@/lib/sustainability';

function snapshot(
  week: string,
  co2 = 4,
  costUSD = 9,
  meals = 3
): SustainabilitySnapshot {
  return { week, co2, costUSD, meals, savedAt: '2026-12-22T00:00:00.000Z' };
}

describe('sustainability currency', () => {
  beforeEach(() => localStorage.clear());

  it('converts at the static approximate rates', () => {
    expect(convertFromUsd(9, 'USD')).toBe(9);
    expect(convertFromUsd(9, 'NPR')).toBe(1197);
    expect(convertFromUsd(9, 'EUR')).toBeCloseTo(8.28);
  });

  it('formats with symbol, grouping and per-currency decimals', () => {
    expect(formatSustainabilityCost(9, 'USD')).toBe('$9.00');
    expect(formatSustainabilityCost(9, 'NPR')).toBe('Rs 1,197');
    expect(formatSustainabilityCost(9, 'EUR')).toBe('€8.28');
    expect(formatSustainabilityCost(0, 'NPR')).toBe('Rs 0');
  });

  it('persists the choice and defaults to USD on junk', () => {
    expect(loadSustainabilityCurrency()).toBe('USD');
    saveSustainabilityCurrency('NPR');
    expect(localStorage.getItem(SUSTAINABILITY_CURRENCY_STORAGE_KEY)).toBe(
      'NPR'
    );
    expect(loadSustainabilityCurrency()).toBe('NPR');
    localStorage.setItem(SUSTAINABILITY_CURRENCY_STORAGE_KEY, 'JPY');
    expect(loadSustainabilityCurrency()).toBe('USD');
  });

  it('labels non-USD rates with rate, source and effective date', () => {
    expect(staticRateNote('USD')).toContain('approximate US prices');
    expect(staticRateNote('NPR')).toContain('1 USD ≈ 133 NPR');
    expect(staticRateNote('NPR')).toContain("MealMate's built-in approximate rate");
    expect(staticRateNote('NPR')).toContain('from 24 Dec 2026');
    expect(staticRateNote('NPR')).toContain('not a live exchange rate');
    expect(staticRateNote('EUR')).toContain('1 USD ≈ 0.92 EUR');
    expect(staticRateNote('EUR')).toContain('from 24 Dec 2026');
  });
});

describe('sustainability history', () => {
  beforeEach(() => localStorage.clear());

  it('keys weeks by their Monday', () => {
    // Tue Dec 22, 2026 → Monday Dec 21, 2026 (local date parts).
    expect(sustainabilityWeekKey(new Date(2026, 11, 22))).toBe('2026-12-21');
    expect(sustainabilityWeekKey(new Date(2026, 11, 21))).toBe('2026-12-21');
    expect(sustainabilityWeekKey(new Date(2026, 11, 27))).toBe('2026-12-21');
  });

  it('records, updates the same week in place, and sorts by week', () => {
    recordSustainabilitySnapshot(snapshot('2026-12-21'));
    recordSustainabilitySnapshot(snapshot('2026-12-14', 6, 12, 5));
    const history = recordSustainabilitySnapshot(
      snapshot('2026-12-21', 3.5, 8, 2)
    );
    expect(history.map((s) => s.week)).toEqual(['2026-12-14', '2026-12-21']);
    expect(history[1]).toMatchObject({ co2: 3.5, costUSD: 8, meals: 2 });
    expect(loadSustainabilityHistory()).toEqual(history);
  });

  it('does not rewrite an unchanged snapshot', () => {
    const first = recordSustainabilitySnapshot(snapshot('2026-12-21'));
    const stored = localStorage.getItem(SUSTAINABILITY_HISTORY_STORAGE_KEY);
    const again = recordSustainabilitySnapshot({
      ...snapshot('2026-12-21'),
      savedAt: '2026-12-23T00:00:00.000Z',
    });
    expect(again).toEqual(first);
    expect(again[0]?.savedAt).toBe('2026-12-22T00:00:00.000Z');
    expect(localStorage.getItem(SUSTAINABILITY_HISTORY_STORAGE_KEY)).toBe(
      stored
    );
    // upsert returns the same reference when nothing changed.
    expect(upsertSustainabilitySnapshot(first, snapshot('2026-12-21'))).toBe(
      first
    );
  });

  it('ignores corrupt or invalid stored history', () => {
    expect(loadSustainabilityHistory()).toEqual([]);
    localStorage.setItem(SUSTAINABILITY_HISTORY_STORAGE_KEY, 'not json');
    expect(loadSustainabilityHistory()).toEqual([]);
    localStorage.setItem(
      SUSTAINABILITY_HISTORY_STORAGE_KEY,
      JSON.stringify([
        snapshot('2026-12-21'),
        { week: 'nope', co2: 1, costUSD: 1, meals: 1, savedAt: 'x' },
        { week: '2026-12-14', co2: -1, costUSD: 1, meals: 1, savedAt: 'x' },
        'junk',
      ])
    );
    expect(loadSustainabilityHistory().map((s) => s.week)).toEqual([
      '2026-12-21',
    ]);
  });

  it('keeps at most 52 weeks', () => {
    let history: SustainabilitySnapshot[] = [];
    for (let i = 0; i < 60; i++) {
      const monday = new Date(Date.UTC(2025, 0, 6 + i * 7));
      history = upsertSustainabilitySnapshot(
        history,
        snapshot(monday.toISOString().slice(0, 10))
      );
    }
    expect(history).toHaveLength(52);
  });
});
