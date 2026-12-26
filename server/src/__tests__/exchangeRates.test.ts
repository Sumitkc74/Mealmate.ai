import {
  getExchangeRates,
  parseFrankfurterRates,
  resetExchangeRatesCacheForTests,
} from '../services/exchangeRates';

const NOW = new Date('2026-12-25T12:00:00Z');
const LIVE_BODY = [
  { date: '2026-12-24', base: 'USD', quote: 'EUR', rate: 0.8611 },
  { date: '2026-12-24', base: 'USD', quote: 'NPR', rate: 142.5 },
];

function fetchReturning(body: unknown, ok = true) {
  return jest.fn(async () => ({
    ok,
    json: async () => body,
  })) as unknown as typeof fetch;
}

beforeEach(() => resetExchangeRatesCacheForTests());

describe('exchange rates (Frankfurter, free/no-key)', () => {
  it('parses live rates with source and rate date', () => {
    const parsed = parseFrankfurterRates(LIVE_BODY, NOW);
    expect(parsed).toMatchObject({
      live: true,
      stale: false,
      rateDate: '2026-12-24',
      ratesFromUsd: { USD: 1, EUR: 0.8611, NPR: 142.5 },
    });
    expect(parsed?.source).toMatch(/Frankfurter/);
  });

  it('rejects missing, malformed, or implausible rates', () => {
    expect(parseFrankfurterRates([], NOW)).toBeNull();
    expect(parseFrankfurterRates({ rates: {} }, NOW)).toBeNull();
    expect(
      parseFrankfurterRates(
        [
          { date: '2026-12-24', quote: 'EUR', rate: 99 },
          { date: '2026-12-24', quote: 'NPR', rate: 142.5 },
        ],
        NOW
      )
    ).toBeNull();
    expect(
      parseFrankfurterRates(
        [{ date: '2026-12-24', quote: 'EUR', rate: 0.86 }],
        NOW
      )
    ).toBeNull();
  });

  it('fetches once and serves the 12-hour cache after that', async () => {
    const fetchFn = fetchReturning(LIVE_BODY);
    const first = await getExchangeRates(fetchFn, NOW);
    const second = await getExchangeRates(
      fetchFn,
      new Date(NOW.getTime() + 60 * 60 * 1000)
    );
    expect(first.live).toBe(true);
    expect(second).toEqual(first);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('falls back to labelled static rates on a cold-start failure', async () => {
    const fetchFn = jest.fn(async () => {
      throw new Error('down');
    }) as unknown as typeof fetch;
    const result = await getExchangeRates(fetchFn, NOW);
    expect(result).toMatchObject({
      live: false,
      stale: false,
      ratesFromUsd: { USD: 1, EUR: 0.92, NPR: 133 },
      rateDate: '2026-12-24',
    });
    expect(result.source).toMatch(/built-in approximate/);
  });

  it('serves stale live rates when a refresh fails, without hammering', async () => {
    await getExchangeRates(fetchReturning(LIVE_BODY), NOW);
    const failing = jest.fn(async () => {
      throw new Error('down');
    }) as unknown as typeof fetch;
    const later = new Date(NOW.getTime() + 13 * 60 * 60 * 1000);
    const stale = await getExchangeRates(failing, later);
    expect(stale).toMatchObject({ live: true, stale: true, rateDate: '2026-12-24' });
    // Failure cache: an immediate retry does not refetch.
    const again = await getExchangeRates(
      failing,
      new Date(later.getTime() + 60 * 1000)
    );
    expect(again.stale).toBe(true);
    expect(failing).toHaveBeenCalledTimes(1);
  });
});
