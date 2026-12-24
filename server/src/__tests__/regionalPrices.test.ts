import {
  BLS_CATALOG,
  createBlsProvider,
  getRegionalReferencePrices,
  parseBlsResponse,
  registerRegionalPriceProvider,
  resetRegionalPriceProviders,
  type RegionalPriceProvider,
} from '../services/regionalPrices';

const blsBody = {
  status: 'REQUEST_SUCCEEDED',
  Results: {
    series: [
      {
        seriesID: 'APU0000701312', // rice, per lb
        data: [
          { year: '2026', period: 'M13', value: '1.080' }, // annual avg: skip
          { year: '2026', period: 'M11', value: '1.115' },
          { year: '2026', period: 'M10', value: '1.101' },
          { year: '2025', period: 'M10', value: '-' }, // missing: skip
        ],
      },
      {
        seriesID: 'APU0000708111', // eggs, per dozen
        data: [{ year: '2026', period: 'M11', value: '2.301' }],
      },
      {
        seriesID: 'APU0000999999', // unknown series: skip
        data: [{ year: '2026', period: 'M11', value: '9.99' }],
      },
      {
        seriesID: 'APU0000709112', // milk, no usable value
        data: [{ year: '2026', period: 'M11', value: '-' }],
      },
    ],
  },
};

describe('regionalPrices', () => {
  beforeEach(() => resetRegionalPriceProviders());

  it('catalog fits one no-key BLS query (25 series max)', () => {
    expect(BLS_CATALOG.length).toBeLessThanOrEqual(25);
    expect(new Set(BLS_CATALOG.map((i) => i.key)).size).toBe(BLS_CATALOG.length);
  });

  it('parses the latest monthly BLS value per item', () => {
    const prices = parseBlsResponse(blsBody);
    expect(prices).toEqual([
      expect.objectContaining({
        key: 'rice',
        price: 1.115,
        unit: 'lb',
        currency: 'USD',
        period: '2026-11',
        seriesId: 'APU0000701312',
      }),
      expect.objectContaining({ key: 'eggs', price: 2.301, unit: 'dozen' }),
    ]);
    expect(parseBlsResponse(null)).toEqual([]);
    expect(parseBlsResponse({ Results: {} })).toEqual([]);
    expect(parseBlsResponse('nope')).toEqual([]);
  });

  it('BLS provider uses the no-key API by default, v2 with a key', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchFn = (async (url: string, init: { body: string }) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return { ok: true, json: async () => blsBody };
    }) as unknown as typeof fetch;

    const noKey = createBlsProvider({ fetchFn, now: () => new Date('2026-12-23T00:00:00Z') });
    const prices = await noKey.fetchPrices();
    expect(prices).toHaveLength(2);
    expect(calls[0]?.url).toBe('https://api.bls.gov/publicAPI/v1/timeseries/data/');
    expect(calls[0]?.body.registrationkey).toBeUndefined();
    expect(calls[0]?.body.startyear).toBe('2025');
    expect(calls[0]?.body.endyear).toBe('2026');

    const withKey = createBlsProvider({ fetchFn, apiKey: 'test-key' });
    await withKey.fetchPrices();
    expect(calls[1]?.url).toBe('https://api.bls.gov/publicAPI/v2/timeseries/data/');
    expect(calls[1]?.body.registrationkey).toBe('test-key');
  });

  it('BLS provider returns null on HTTP failure instead of throwing', async () => {
    const provider = createBlsProvider({
      fetchFn: (async () => ({ ok: false, json: async () => ({}) })) as unknown as typeof fetch,
    });
    await expect(provider.fetchPrices()).resolves.toBeNull();
  });

  it('caches successes, serves stale on refresh failure, labels source', async () => {
    let calls = 0;
    let fail = false;
    const provider: RegionalPriceProvider = {
      currency: 'USD',
      source: 'Test Source',
      sourceUrl: 'https://example.com/prices',
      async fetchPrices() {
        calls += 1;
        if (fail) throw new Error('down');
        return parseBlsResponse(blsBody);
      },
    };
    registerRegionalPriceProvider(provider);

    const t0 = Date.parse('2026-12-23T00:00:00Z');
    const first = await getRegionalReferencePrices('USD', () => t0);
    expect(first.available).toBe(true);
    expect(first.source).toBe('Test Source');
    expect(first.retrievedAt).toBe('2026-12-23T00:00:00.000Z');
    expect(first.prices).toHaveLength(2);

    // Fresh cache: no second provider call.
    await getRegionalReferencePrices('USD', () => t0 + 60_000);
    expect(calls).toBe(1);

    // After the TTL a failed refresh serves the old data as stale.
    fail = true;
    const stale = await getRegionalReferencePrices(
      'USD',
      () => t0 + 25 * 60 * 60 * 1000
    );
    expect(stale.available).toBe(true);
    expect(stale.stale).toBe(true);
    expect(stale.prices).toHaveLength(2);
    expect(calls).toBe(2);
  });

  it('currencies without a provider fall back with a plain message', async () => {
    const npr = await getRegionalReferencePrices('NPR');
    expect(npr.available).toBe(false);
    expect(npr.prices).toEqual([]);
    expect(npr.message).toMatch(/Nepal/);
    const eur = await getRegionalReferencePrices('EUR');
    expect(eur.available).toBe(false);
    expect(eur.message).toMatch(/Europe/);
  });

  it('provider failure with no cache falls back, and is not retried at once', async () => {
    let calls = 0;
    registerRegionalPriceProvider({
      currency: 'USD',
      source: 'Test Source',
      sourceUrl: 'https://example.com/prices',
      async fetchPrices() {
        calls += 1;
        return null;
      },
    });
    const t0 = Date.parse('2026-12-23T00:00:00Z');
    const first = await getRegionalReferencePrices('USD', () => t0);
    expect(first.available).toBe(false);
    expect(first.message).toMatch(/not available right now/);
    await getRegionalReferencePrices('USD', () => t0 + 60_000);
    expect(calls).toBe(1); // failure is cached for an hour
  });
});
