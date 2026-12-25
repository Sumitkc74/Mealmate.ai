import {
  BLS_CATALOG,
  createBlsProvider,
  createFallbackRegionalPriceProvider,
  createFredProvider,
  FRED_MAX_SERIES_PER_REQUEST,
  getRegionalReferencePrices,
  parseBlsResponse,
  parseFredCsv,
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

  // Wide CSV as fredgraph.csv returns it (verified live Dec 24, 2026):
  // empty cells for missing months, discontinued series simply stop.
  const fredCsv = [
    'observation_date,APU0000701312,APU0000708111,APU0000712406,APU0000999999',
    '2020-03-01,0.900,1.500,2.437,9.99',
    '2026-10-01,1.101,,2.500,9.99',
    '2026-11-01,1.115,2.301,,9.99',
    '2027-01-01,9.999,9.999,,9.99',
  ].join('\n');

  it('parses FRED CSV, dropping stale, future and unknown series', () => {
    const prices = parseFredCsv(fredCsv, new Date('2026-12-24T00:00:00Z'));
    // Peppers (APU0000712406) last real value is 2020-03 on FRED;
    // the 2026-10 cell here is >6 months before a 2027 "now" check
    // below, and the future 2027 row never wins.
    expect(prices).toEqual([
      expect.objectContaining({
        key: 'rice',
        price: 1.115,
        unit: 'lb',
        period: '2026-11',
        seriesId: 'APU0000701312',
      }),
      expect.objectContaining({ key: 'eggs', price: 2.301, period: '2026-11' }),
      expect.objectContaining({ key: 'peppers', price: 2.5, period: '2026-10' }),
    ]);
    const later = parseFredCsv(fredCsv, new Date('2027-05-01T00:00:00Z'));
    expect(later.map((p) => p.key)).toEqual(['rice', 'eggs']);
    expect(parseFredCsv('', new Date())).toEqual([]);
    expect(parseFredCsv('nope\n2026-11-01,1', new Date())).toEqual([]);
  });

  it('FRED provider chunks at 12 series and sends an explicit user agent', async () => {
    const urls: string[] = [];
    const agents: string[] = [];
    const fetchFn = (async (
      url: string,
      init: { headers: Record<string, string> }
    ) => {
      urls.push(url);
      agents.push(init.headers['User-Agent'] ?? '');
      const ids = (url.split('id=')[1] ?? '').split(',');
      const csv = [
        `observation_date,${ids.join(',')}`,
        `2026-11-01,${ids.map(() => '1.234').join(',')}`,
      ].join('\n');
      return { ok: true, status: 200, text: async () => csv };
    }) as unknown as typeof fetch;

    const provider = createFredProvider({
      fetchFn,
      now: () => new Date('2026-12-24T00:00:00Z'),
      logger: () => undefined,
    });
    const prices = await provider.fetchPrices();
    expect(prices).toHaveLength(BLS_CATALOG.length);
    expect(urls).toHaveLength(
      Math.ceil(BLS_CATALOG.length / FRED_MAX_SERIES_PER_REQUEST)
    );
    for (const url of urls) {
      expect(url.startsWith('https://fred.stlouisfed.org/graph/fredgraph.csv?id=')).toBe(true);
      expect((url.split('id=')[1] ?? '').split(',').length).toBeLessThanOrEqual(12);
    }
    expect(agents.every((a) => a.includes('MealMate'))).toBe(true);
    expect(provider.source).toMatch(/FRED, Federal Reserve Bank of St\. Louis/);
    expect(provider.source).toMatch(/Bureau of Labor Statistics/);
  });

  it('FRED provider keeps one chunk when the other fails', async () => {
    let calls = 0;
    const fetchFn = (async (url: string) => {
      calls += 1;
      if (url.includes('APU0000701111')) {
        return { ok: false, status: 404, text: async () => '' };
      }
      const ids = (url.split('id=')[1] ?? '').split(',');
      const csv = [
        `observation_date,${ids.join(',')}`,
        `2026-11-01,${ids.map(() => '2.500').join(',')}`,
      ].join('\n');
      return { ok: true, status: 200, text: async () => csv };
    }) as unknown as typeof fetch;
    const provider = createFredProvider({
      fetchFn,
      now: () => new Date('2026-12-24T00:00:00Z'),
      logger: () => undefined,
    });
    const prices = await provider.fetchPrices();
    expect(prices).toHaveLength(BLS_CATALOG.length - 12);
    expect(calls).toBe(2); // 404 is not retried
  });

  it('fallback chain: BLS first, FRED labeled as FRED when BLS fails', async () => {
    const order: string[] = [];
    const bls: RegionalPriceProvider = {
      currency: 'USD',
      source: 'BLS Source',
      sourceUrl: 'https://bls.example',
      async fetchPrices() {
        order.push('bls');
        return null;
      },
    };
    const fred: RegionalPriceProvider = {
      currency: 'USD',
      source: 'FRED Source',
      sourceUrl: 'https://fred.example',
      async fetchPrices() {
        order.push('fred');
        return parseBlsResponse(blsBody);
      },
    };
    registerRegionalPriceProvider(
      createFallbackRegionalPriceProvider(bls, fred, {
        logger: () => undefined,
      })
    );
    const result = await getRegionalReferencePrices(
      'USD',
      () => Date.parse('2026-12-24T00:00:00Z')
    );
    expect(order).toEqual(['bls', 'fred']);
    expect(result.available).toBe(true);
    expect(result.source).toBe('FRED Source');
    expect(result.sourceUrl).toBe('https://fred.example');
    expect(result.prices).toHaveLength(2);
  });

  it('fallback chain does not call FRED when BLS answers, and both failing is plain', async () => {
    let fredCalls = 0;
    const chain = createFallbackRegionalPriceProvider(
      {
        currency: 'USD',
        source: 'BLS Source',
        sourceUrl: 'https://bls.example',
        async fetchPrices() {
          return parseBlsResponse(blsBody);
        },
      },
      {
        currency: 'USD',
        source: 'FRED Source',
        sourceUrl: 'https://fred.example',
        async fetchPrices() {
          fredCalls += 1;
          return null;
        },
      },
      { logger: () => undefined }
    );
    const ok = await chain.fetchPrices();
    expect(ok).toMatchObject({ source: 'BLS Source' });
    expect(fredCalls).toBe(0);

    registerRegionalPriceProvider(
      createFallbackRegionalPriceProvider(
        {
          currency: 'USD',
          source: 'BLS Source',
          sourceUrl: 'https://bls.example',
          async fetchPrices() {
            throw new Error('blocked');
          },
        },
        {
          currency: 'USD',
          source: 'FRED Source',
          sourceUrl: 'https://fred.example',
          async fetchPrices() {
            return null;
          },
        },
        { logger: () => undefined }
      )
    );
    const down = await getRegionalReferencePrices('USD');
    expect(down.available).toBe(false);
    expect(down.message).toMatch(/not available right now/);
  });
});

import { createWfpNepalProvider, parseWfpNepalCsv } from '../services/regionalPrices';

describe('WFP Nepal provider', () => {
  const header = 'date,admin1,admin2,market,market_id,latitude,longitude,category,commodity,commodity_id,unit,priceflag,pricetype,currency,price,usdprice';
  const row = (date: string, commodity: string, unit: string, price: number, type = 'Retail', currency = 'NPR') =>
    `${date},Bagmati,KATHMANDU,Kathmandu,1,27.7,85.3,cat,${commodity},1,${unit},actual,${type},${currency},${price},0`;
  const csv = [
    header,
    row('2026-09-15', 'Rice (medium grain)', 'KG', 90),
    row('2026-10-15', 'Rice (medium grain)', 'KG', 100),
    row('2026-10-15', 'Rice (medium grain)', 'KG', 110),
    row('2026-10-15', 'Rice (medium grain)', 'KG', 300),
    row('2026-10-15', 'Eggs', 'Unit', 25),
    row('2026-10-15', 'Eggs', 'Unit', 27),
    row('2026-10-15', 'Milk', 'L', 100, 'Wholesale'),
    row('2025-01-15', 'Sugar', 'KG', 100),
    row('2026-10-15', 'Unknown thing', 'KG', 50),
  ].join('\n');
  const now = new Date('2026-12-24T00:00:00Z');

  it('median across markets for latest month, eggs per dozen, stale dropped', () => {
    const prices = parseWfpNepalCsv(csv, now);
    expect(prices).toEqual([
      expect.objectContaining({ key: 'rice', price: 110, unit: 'kg', currency: 'NPR', period: '2026-10' }),
      expect.objectContaining({ key: 'eggs', price: 312, unit: 'dozen', currency: 'NPR' }),
    ]);
  });

  it('provider labels WFP via HDX and fails plainly', async () => {
    const ok = createWfpNepalProvider({
      now: () => now,
      fetchFn: (async () => ({ ok: true, text: async () => csv })) as unknown as typeof fetch,
    });
    expect(ok.currency).toBe('NPR');
    expect(ok.source).toMatch(/WFP.*HDX/);
    const fetched = await ok.fetchPrices();
    expect(Array.isArray(fetched) ? fetched.length : fetched?.prices.length).toBe(2);
    const down = createWfpNepalProvider({
      now: () => now,
      logger: () => undefined,
      fetchFn: (async () => { throw new Error('down'); }) as unknown as typeof fetch,
    });
    expect(await down.fetchPrices()).toBeNull();
  });
});
