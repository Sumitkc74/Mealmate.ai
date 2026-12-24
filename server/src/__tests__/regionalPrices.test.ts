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
      fetchFn: (async () => ({ ok: false, status: 400, json: async () => ({}) })) as unknown as typeof fetch,
      logger: () => undefined,
    });
    await expect(provider.fetchPrices()).resolves.toBeNull();
  });

  it('falls back from a rejected v2 key to the no-key v1 API', async () => {
    // BLS answers an invalid key with HTTP 200, status
    // REQUEST_NOT_PROCESSED, no series, and a message echoing the key.
    const urls: string[] = [];
    const logs: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(url);
      if (url.includes('/v2/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'REQUEST_NOT_PROCESSED',
            message: ['The key:bad-key provided by the User is invalid.'],
            Results: {},
          }),
        };
      }
      return { ok: true, status: 200, json: async () => blsBody };
    }) as unknown as typeof fetch;

    const provider = createBlsProvider({
      fetchFn,
      apiKey: 'bad-key',
      logger: (m) => logs.push(m),
    });
    const prices = await provider.fetchPrices();
    expect(prices).toHaveLength(2);
    expect(urls).toEqual([
      'https://api.bls.gov/publicAPI/v2/timeseries/data/',
      'https://api.bls.gov/publicAPI/v1/timeseries/data/',
    ]);
    expect(logs.join(' ')).toMatch(/BLS_API_KEY may be invalid/);
    expect(logs.join(' ')).not.toContain('bad-key');
  });

  it('treats a blank key as no key and retries a transient failure once', async () => {
    const urls: string[] = [];
    let calls = 0;
    const fetchFn = (async (url: string) => {
      urls.push(url);
      calls += 1;
      if (calls === 1) throw new Error('network down');
      return { ok: true, status: 200, json: async () => blsBody };
    }) as unknown as typeof fetch;

    const provider = createBlsProvider({
      fetchFn,
      apiKey: '   ',
      retryDelayMs: 0,
      sleepFn: async () => undefined,
      logger: () => undefined,
    });
    const prices = await provider.fetchPrices();
    expect(prices).toHaveLength(2);
    expect(urls).toEqual([
      'https://api.bls.gov/publicAPI/v1/timeseries/data/',
      'https://api.bls.gov/publicAPI/v1/timeseries/data/',
    ]);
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
    expect(calls).toBe(1); // failure is cached, but only briefly
    // After five minutes the provider is tried again, so a transient
    // failure does not pin `available: false` for an hour.
    await getRegionalReferencePrices('USD', () => t0 + 5 * 60_000 + 1);
    expect(calls).toBe(2);
  });
});
