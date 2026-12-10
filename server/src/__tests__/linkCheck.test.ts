// SSRF guard resolves hostnames before fetching; tests must not depend
// on real DNS. Every host resolves to a public address here — the
// guard's private-address blocking is covered in ssrfGuard.test.ts.
jest.mock('node:dns/promises', () => ({
  lookup: jest.fn(async () => [{ address: '93.184.216.34', family: 4 }]),
}));
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { Recipe } from '../models/Recipe';
import { LinkCheckReport } from '../models/LinkCheckReport';
import {
  getLinkCheckReport,
  runLinkCheck,
} from '../services/linkCheck';
import {
  frontendBaseUrl,
  isMailConfigured,
  ownerInbox,
  sendLinkCheckAlert,
} from '../services/mailer';

jest.mock('../services/mailer', () => ({
  isMailConfigured: jest.fn(),
  sendPasswordResetEmail: jest.fn(),
  sendDeletionScheduledToAccountOwner: jest.fn(),
  sendDeletionScheduledToAdmin: jest.fn(),
  sendDeletionRecoveredToAccountOwner: jest.fn(),
  sendDeletionRecoveredToAdmin: jest.fn(),
  sendLinkCheckAlert: jest.fn(),
  frontendBaseUrl: jest.fn(() => 'http://localhost:3000'),
  ownerInbox: jest.fn(() => 'owner@example.com'),
}));

const mockedIsMailConfigured = isMailConfigured as jest.Mock;
const mockedOwnerInbox = ownerInbox as jest.Mock;
const mockedAlertMail = sendLinkCheckAlert as jest.Mock;

void frontendBaseUrl;
void mockedOwnerInbox;

async function makeRecipe(title: string, imageUrl: string) {
  return Recipe.create({
    title,
    ingredients: [{ name: 'water', quantity: 500, unit: 'ml' }],
    instructions: ['Boil.'],
    prepTime: 5,
    cookTime: 10,
    servings: 2,
    imageUrl,
    source: 'ai-generated',
  });
}

async function seedReport(lastCheckedAt: Date) {
  return LinkCheckReport.create({
    lastCheckedAt,
    items: [],
    previousBrokenUrls: [],
  });
}

type FetchBehavior = { ok: boolean; status: number } | 'throw';

/**
 * Mock global fetch. `behavior(url, callIndex)` decides each response
 * (callIndex is 1-based per URL); anything not mentioned loads fine.
 * Records every call so tests can prove the retry and the GET method.
 */
function mockFetch(behavior: (url: string, callIndex: number) => FetchBehavior) {
  const counts = new Map<string, number>();
  const calls: { url: string; method: string | undefined }[] = [];
  const spy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    calls.push({ url, method: init?.method });
    const n = (counts.get(url) ?? 0) + 1;
    counts.set(url, n);
    const result = behavior(url, n);
    if (result === 'throw') throw new Error('network down');
    return result as Response;
  });
  return { spy, calls, counts };
}

const ALL_OK: (url: string, callIndex: number) => FetchBehavior = () => ({
  ok: true,
  status: 200,
});

describe('runLinkCheck', () => {
  beforeAll(async () => {
    await connectInMemoryDB();
    await LinkCheckReport.syncIndexes();
  });

  beforeEach(async () => {
    mockedIsMailConfigured.mockReset();
    mockedAlertMail.mockReset();
    mockedIsMailConfigured.mockReturnValue(true);
  });

  afterEach(async () => {
    await clearDB();
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await disconnectInMemoryDB();
  });

  it('reports all OK, stores the report, and sends no email', async () => {
    await makeRecipe('Good Soup', 'https://image.pollinations.ai/prompt/Good%20Soup');
    const { spy } = mockFetch(ALL_OK);
    const result = await runLinkCheck({ retryDelayMs: 0 });
    spy.mockRestore();

    expect(result).toEqual({
      checked: 38,
      broken: 0,
      fixed: 0,
      newlyBroken: 0,
      emailed: false,
      skipped: false,
    });
    expect(mockedAlertMail).not.toHaveBeenCalled();
    const report = await getLinkCheckReport();
    expect(report.lastCheckedAt).toBeInstanceOf(Date);
    expect(report.items).toHaveLength(38);
    expect(report.items.every((item) => item.ok)).toBe(true);
  });

  it('skips a non-forced run when the previous report is recent', async () => {
    const lastCheckedAt = new Date();
    await seedReport(lastCheckedAt);
    const { spy, calls } = mockFetch(ALL_OK);

    const result = await runLinkCheck({ retryDelayMs: 0, force: false });
    spy.mockRestore();

    expect(result).toEqual({
      checked: 0,
      broken: 0,
      fixed: 0,
      newlyBroken: 0,
      emailed: false,
      skipped: true,
    });
    expect(calls).toHaveLength(0);
    expect((await getLinkCheckReport()).lastCheckedAt?.getTime()).toBe(
      lastCheckedAt.getTime()
    );
  });

  it('runs a non-forced check when there is no previous report', async () => {
    const { spy, calls } = mockFetch(ALL_OK);

    const result = await runLinkCheck({ retryDelayMs: 0, force: false });
    spy.mockRestore();

    expect(result.skipped).toBe(false);
    expect(result.checked).toBe(37);
    expect(calls).toHaveLength(37);
  });

  it('runs a non-forced check when the previous report is due', async () => {
    await seedReport(new Date(Date.now() - 24 * 60 * 60 * 1000 - 1000));
    const { spy, calls } = mockFetch(ALL_OK);

    const result = await runLinkCheck({ retryDelayMs: 0, force: false });
    spy.mockRestore();

    expect(result.skipped).toBe(false);
    expect(result.checked).toBe(37);
    expect(calls).toHaveLength(37);
  });

  it('forced run ignores a recent previous report', async () => {
    await seedReport(new Date());
    const { spy, calls } = mockFetch(ALL_OK);

    const result = await runLinkCheck({ retryDelayMs: 0, force: true });
    spy.mockRestore();

    expect(result.skipped).toBe(false);
    expect(result.checked).toBe(37);
    expect(calls).toHaveLength(37);
  });

  it('retries a failed URL once, then reports it as broken', async () => {
    const badUrl = 'https://example.com/gone.jpg';
    await makeRecipe('Gone Soup', badUrl);
    const { spy, counts } = mockFetch((url) =>
      url === badUrl ? { ok: false, status: 404 } : { ok: true, status: 200 }
    );
    const result = await runLinkCheck({ retryDelayMs: 0 });
    spy.mockRestore();

    expect(result.broken).toBe(1);
    expect(result.newlyBroken).toBe(1);
    expect(result.emailed).toBe(true);
    // First pass + one retry.
    expect(counts.get(badUrl)).toBe(2);
    const report = await getLinkCheckReport();
    const item = report.items.find((i) => i.url === badUrl);
    expect(item).toMatchObject({ kind: 'recipe-image', label: 'Gone Soup', status: 404, ok: false });
    expect(mockedAlertMail).toHaveBeenCalledTimes(1);
    expect(mockedAlertMail.mock.calls[0][1]).toHaveLength(1);
    expect(mockedAlertMail.mock.calls[0][1][0].url).toBe(badUrl);
  });

  it('a failure that recovers on retry is OK, not broken', async () => {
    const flakyUrl = 'https://example.com/flaky.jpg';
    await makeRecipe('Flaky Soup', flakyUrl);
    const { spy, counts } = mockFetch((url, n) =>
      url === flakyUrl && n === 1
        ? { ok: false, status: 402 }
        : { ok: true, status: 200 }
    );
    const result = await runLinkCheck({ retryDelayMs: 0 });
    spy.mockRestore();

    expect(result.broken).toBe(0);
    expect(counts.get(flakyUrl)).toBe(2);
    expect(mockedAlertMail).not.toHaveBeenCalled();
  });

  it('heals a broken Pollinations image to its bare form when that loads', async () => {
    const paramUrl =
      'https://image.pollinations.ai/prompt/Bad%20Soup?width=600&height=400&nologo=true&seed=456';
    const bareUrl = 'https://image.pollinations.ai/prompt/Bad%20Soup';
    const recipe = await makeRecipe('Bad Soup', paramUrl);
    const { spy } = mockFetch((url) => {
      if (url === paramUrl) return { ok: false, status: 402 };
      return { ok: true, status: 200 };
    });
    const result = await runLinkCheck({ retryDelayMs: 0 });
    spy.mockRestore();

    expect(result.fixed).toBe(1);
    expect(result.broken).toBe(0);
    expect((await Recipe.findById(recipe._id).lean())?.imageUrl).toBe(bareUrl);
    const report = await getLinkCheckReport();
    const item = report.items.find((i) => i.label === 'Bad Soup');
    expect(item).toMatchObject({ url: paramUrl, ok: false, fixed: true });
    expect(mockedAlertMail).not.toHaveBeenCalled();
  });

  it('never rewrites a non-Pollinations URL, only reports it', async () => {
    const badUrl = 'https://example.com/gone.jpg';
    const recipe = await makeRecipe('Gone Soup', badUrl);
    const { spy } = mockFetch((url) =>
      url === badUrl ? { ok: false, status: 404 } : { ok: true, status: 200 }
    );
    const result = await runLinkCheck({ retryDelayMs: 0 });
    spy.mockRestore();

    expect(result.fixed).toBe(0);
    expect(result.broken).toBe(1);
    expect((await Recipe.findById(recipe._id).lean())?.imageUrl).toBe(badUrl);
  });

  it('leaves a Pollinations URL alone when its bare form does not load either', async () => {
    const paramUrl =
      'https://image.pollinations.ai/prompt/Dead%20Soup?width=600&height=400&nologo=true&seed=1';
    const recipe = await makeRecipe('Dead Soup', paramUrl);
    const { spy } = mockFetch((url) =>
      url.includes('Dead%20Soup') ? { ok: false, status: 402 } : { ok: true, status: 200 }
    );
    const result = await runLinkCheck({ retryDelayMs: 0 });
    spy.mockRestore();

    expect(result.fixed).toBe(0);
    expect(result.broken).toBe(1);
    expect((await Recipe.findById(recipe._id).lean())?.imageUrl).toBe(paramUrl);
  });

  it('emails only newly broken items, never the same ones twice', async () => {
    const firstBad = 'https://example.com/first.jpg';
    const secondBad = 'https://example.com/second.jpg';
    await makeRecipe('First Soup', firstBad);
    await makeRecipe('Second Soup', secondBad);
    const failing = new Set([firstBad]);
    const { spy } = mockFetch((url) =>
      failing.has(url) ? { ok: false, status: 404 } : { ok: true, status: 200 }
    );

    await runLinkCheck({ retryDelayMs: 0 });
    expect(mockedAlertMail).toHaveBeenCalledTimes(1);
    expect(mockedAlertMail.mock.calls[0][1].map((i: { url: string }) => i.url)).toEqual([
      firstBad,
    ]);

    // Same breakage again: no new email.
    mockedAlertMail.mockClear();
    await runLinkCheck({ retryDelayMs: 0 });
    expect(mockedAlertMail).not.toHaveBeenCalled();

    // A different URL breaks: emailed once, listing only the new one.
    failing.add(secondBad);
    await runLinkCheck({ retryDelayMs: 0 });
    expect(mockedAlertMail).toHaveBeenCalledTimes(1);
    expect(mockedAlertMail.mock.calls[0][1].map((i: { url: string }) => i.url)).toEqual([
      secondBad,
    ]);
    spy.mockRestore();
  });

  it('a network error is a broken item with status error, not a crash', async () => {
    const downUrl = 'https://example.com/down.jpg';
    await makeRecipe('Down Soup', downUrl);
    const { spy } = mockFetch((url) =>
      url === downUrl ? 'throw' : { ok: true, status: 200 }
    );
    const result = await runLinkCheck({ retryDelayMs: 0 });
    spy.mockRestore();

    expect(result.broken).toBe(1);
    const report = await getLinkCheckReport();
    expect(report.items.find((i) => i.url === downUrl)).toMatchObject({
      status: 'error',
      ok: false,
    });
  });

  it('a mail failure never fails the run', async () => {
    const badUrl = 'https://example.com/gone.jpg';
    await makeRecipe('Gone Soup', badUrl);
    mockedAlertMail.mockRejectedValue(new Error('Resend down'));
    const { spy } = mockFetch((url) =>
      url === badUrl ? { ok: false, status: 404 } : { ok: true, status: 200 }
    );
    const result = await runLinkCheck({ retryDelayMs: 0 });
    spy.mockRestore();

    expect(result.broken).toBe(1);
    expect(result.emailed).toBe(false);
    const report = await getLinkCheckReport();
    expect(report.items).toHaveLength(38);
  });

  it('checks with GET, never HEAD', async () => {
    await makeRecipe('Good Soup', 'https://image.pollinations.ai/prompt/Good%20Soup');
    const { spy, calls } = mockFetch(ALL_OK);
    await runLinkCheck({ retryDelayMs: 0 });
    spy.mockRestore();

    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.method).toBeUndefined();
    }
  });

  it('a second run while one is in progress is skipped', async () => {
    await makeRecipe('Good Soup', 'https://image.pollinations.ai/prompt/Good%20Soup');
    let release!: (value: { ok: boolean; status: number }) => void;
    const gate = new Promise<{ ok: boolean; status: number }>((resolve) => {
      release = resolve;
    });
    const spy = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => gate as unknown as Promise<Response>);
    const first = runLinkCheck({ retryDelayMs: 0 });
    const second = await runLinkCheck({ retryDelayMs: 0 });
    expect(second.skipped).toBe(true);
    release({ ok: true, status: 200 });
    const result = await first;
    expect(result.skipped).toBe(false);
    expect(result.checked).toBe(38);
    spy.mockRestore();
  });
});
