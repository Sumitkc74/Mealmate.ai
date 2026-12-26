/**
 * Targeted branch-coverage tests for pure server utilities: invalid /
 * boundary inputs the integration suites never send (pagination types,
 * rolled-over dates, unknown timezones, malformed image credits,
 * header fallbacks, substitution note screening, keyword-fallback
 * ranking constraints). Each test asserts behaviour, not just coverage.
 */
import { normalizePagination, parsePagination } from '../utils/pagination';
import {
  addWeeks,
  calendarDateInTimezone,
  currentWeekStart,
  normalizeWeekStartDate,
  parseWeekStartDate,
} from '../utils/week';
import { deriveImageSource, normalizeImageCredit } from '../utils/imageSource';
import { correlationId } from '../middleware/correlationId';
import {
  isSubstitutionSafe,
  substitutionInstructionTexts,
  substitutionScreenTexts,
} from '../utils/substitutionSafety';
import { keywordRank } from '../utils/semanticFallback';

describe('pagination invalid inputs', () => {
  it('falls back to defaults for non-numeric, empty, and non-finite values', () => {
    expect(normalizePagination(undefined, 20)).toEqual({ limit: 20, offset: 0 });
    expect(normalizePagination({ limit: 'abc', offset: '' }, 20)).toEqual({
      limit: 20,
      offset: 0,
    });
    expect(normalizePagination({ limit: Number.NaN, offset: Infinity }, 20)).toEqual({
      limit: 20,
      offset: 0,
    });
    expect(normalizePagination({ limit: {}, offset: [] }, 20)).toEqual({
      limit: 20,
      offset: 0,
    });
  });

  it('clamps limit to max, truncates fractions, ignores non-positive values', () => {
    expect(normalizePagination({ limit: 9999, offset: 5.9 }, 20, 100)).toEqual({
      limit: 100,
      offset: 5,
    });
    expect(normalizePagination({ limit: 0, offset: -3 }, 20)).toEqual({
      limit: 20,
      offset: 0,
    });
    expect(normalizePagination({ limit: ' 30 ', offset: '10' }, 20)).toEqual({
      limit: 30,
      offset: 10,
    });
  });

  it('legacy page only applies without an explicit offset and above page 1', () => {
    expect(parsePagination({ page: '3', limit: '10' }, 20)).toEqual({
      limit: 10,
      offset: 20,
      page: 3,
    });
    expect(parsePagination({ page: '1', limit: '10' }, 20).offset).toBe(0);
    expect(parsePagination({ page: 'x', limit: '10' }, 20).offset).toBe(0);
    expect(parsePagination({ page: '3', offset: '5', limit: '10' }, 20)).toEqual({
      limit: 10,
      offset: 5,
      page: 1,
    });
    expect(parsePagination(undefined, 20)).toEqual({ limit: 20, offset: 0, page: 1 });
  });
});

describe('week helpers invalid inputs', () => {
  it('rejects non-strings, malformed strings, and rolled-over dates', () => {
    expect(parseWeekStartDate(undefined)).toBeNull();
    expect(parseWeekStartDate(20260105)).toBeNull();
    expect(parseWeekStartDate('next monday')).toBeNull();
    expect(parseWeekStartDate('2026-02-31')).toBeNull();
    expect(parseWeekStartDate('2026-13-01')).toBeNull();
  });

  it('normalizes a mid-week date to its Monday from string or Date', () => {
    // 2026-01-07 is a Wednesday; its Monday is 2026-01-05.
    expect(parseWeekStartDate('2026-01-07')?.toISOString()).toBe(
      '2026-01-05T00:00:00.000Z'
    );
    expect(normalizeWeekStartDate('2026-01-11T15:00:00Z').toISOString()).toBe(
      '2026-01-05T00:00:00.000Z'
    );
    expect(
      normalizeWeekStartDate(new Date('2026-01-05T00:00:00Z')).toISOString()
    ).toBe('2026-01-05T00:00:00.000Z');
  });

  it('timezone calendar date: missing/unknown zone is null, real zone shifts the day', () => {
    const now = new Date('2026-01-05T02:00:00Z'); // still Jan 4 in Los Angeles
    expect(calendarDateInTimezone(now, undefined)).toBeNull();
    expect(calendarDateInTimezone(now, 'Not/AZone')).toBeNull();
    expect(calendarDateInTimezone(now, 'America/Los_Angeles')?.toISOString()).toBe(
      '2026-01-04T00:00:00.000Z'
    );
    expect(calendarDateInTimezone(now, 'Asia/Kathmandu')?.toISOString()).toBe(
      '2026-01-05T00:00:00.000Z'
    );
  });

  it('currentWeekStart priority: client date, then timezone, then UTC', () => {
    const now = new Date('2026-01-05T02:00:00Z'); // Monday UTC, Sunday in LA
    expect(
      currentWeekStart({ weekStartDate: '2025-12-29', timezone: 'America/Los_Angeles', now })
        .toISOString()
    ).toBe('2025-12-29T00:00:00.000Z');
    expect(currentWeekStart({ timezone: 'America/Los_Angeles', now }).toISOString()).toBe(
      '2025-12-29T00:00:00.000Z'
    );
    expect(currentWeekStart({ now }).toISOString()).toBe('2026-01-05T00:00:00.000Z');
    expect(addWeeks(new Date('2026-01-05T00:00:00Z'), -1).toISOString()).toBe(
      '2025-12-29T00:00:00.000Z'
    );
  });
});

describe('image source and credit normalization', () => {
  it('derives source by host and rejects local/invalid URLs', () => {
    expect(deriveImageSource(undefined)).toBeUndefined();
    expect(deriveImageSource(null)).toBeUndefined();
    expect(deriveImageSource('/static/recipes/x.jpg')).toBeUndefined();
    expect(deriveImageSource('/anything')).toBeUndefined();
    expect(deriveImageSource('not a url')).toBeUndefined();
    expect(deriveImageSource('https://upload.wikimedia.org/a.jpg')).toBe('wikimedia');
    expect(deriveImageSource('https://en.wikipedia.org/wiki/X')).toBe('wikimedia');
    expect(deriveImageSource('https://image.pollinations.ai/prompt/x')).toBe(
      'pollinations'
    );
    expect(deriveImageSource('https://example.com/x.jpg')).toBe('user');
  });

  it('cleans credit text/entities and keeps only https URLs', () => {
    expect(normalizeImageCredit(undefined)).toBeUndefined();
    expect(normalizeImageCredit({})).toBeUndefined();
    expect(
      normalizeImageCredit({ title: '<b></b>', licenseUrl: 'http://example.com' })
    ).toBeUndefined();
    const credit = normalizeImageCredit({
      creator: ' Jane &amp; &quot;JD&quot; &#39;Doe&#39; ',
      license_url: 'https://example.com/license',
      sourceUrl: 'not a url',
    });
    expect(credit?.creator).toBe('Jane & "JD" \'Doe\'');
    expect(credit?.licenseUrl).toBe('https://example.com/license');
    expect(credit?.sourceUrl).toBeUndefined();
  });
});

describe('correlation id middleware', () => {
  function run(headers: Record<string, string>) {
    const req = { headers } as never;
    const setHeader = jest.fn();
    const next = jest.fn();
    correlationId()(req, { setHeader } as never, next);
    return { req: req as { correlationId?: string }, setHeader, next };
  }

  it('prefers X-Correlation-ID, falls back to X-Request-ID, then generates', () => {
    expect(run({ 'x-correlation-id': ' abc ', 'x-request-id': 'def' }).req.correlationId)
      .toBe('abc');
    expect(run({ 'x-request-id': 'def' }).req.correlationId).toBe('def');
    const generated = run({ 'x-correlation-id': '   ' });
    expect(generated.req.correlationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    );
    expect(generated.setHeader).toHaveBeenCalledWith(
      'X-Correlation-ID',
      generated.req.correlationId
    );
    expect(generated.next).toHaveBeenCalledTimes(1);
  });
});

describe('substitution safety screening', () => {
  it('only directive note clauses are screened', () => {
    expect(substitutionInstructionTexts(undefined)).toEqual([]);
    expect(substitutionInstructionTexts('')).toEqual([]);
    expect(
      substitutionInstructionTexts(
        'Whips like egg whites. Requires extra egg; serve with parmesan. Tastes great.'
      )
    ).toEqual(['Requires extra egg', 'serve with parmesan']);
    expect(substitutionScreenTexts({ substitute: 'aquafaba' })).toEqual(['aquafaba']);
    expect(
      substitutionScreenTexts({ substitute: 'x', context: '  ', notes: 'Add egg.' })
    ).toEqual(['x', 'Add egg']);
  });

  it('comparison notes do not block, instruction notes and context do', () => {
    const sub = { substitute: 'aquafaba', notes: 'Whips like egg whites.' };
    expect(isSubstitutionSafe(sub, ['egg'], [])).toBe(true);
    expect(
      isSubstitutionSafe({ substitute: 'aquafaba', notes: 'Requires extra egg.' }, ['egg'], [])
    ).toBe(false);
    expect(
      isSubstitutionSafe({ substitute: 'yogurt', context: 'sheep-dairy' }, ['dairy'], [])
    ).toBe(false);
    expect(isSubstitutionSafe({ substitute: 'tofu' }, [], ['vegan'])).toBe(true);
  });
});

describe('keyword fallback ranking constraints', () => {
  const recipes = [
    { title: 'Tomato Pasta', tags: ['dinner'], cuisine: 'italian',
      ingredients: ['pasta', 'tomato'], prepTime: 10, cookTime: 20 },
    { title: 'Chicken Noodle Soup', tags: ['soup'], cuisine: 'american',
      ingredients: [{ name: 'chicken' }, { name: 'noodles' }], prepTime: 15, cookTime: 40 },
    { title: 'Eggplant Curry', tags: ['curry'], cuisine: 'indian',
      ingredients: ['eggplant', 'curry paste'], description: 'warm and hearty',
      prepTime: 10, cookTime: 25 },
  ];

  it('stopword-only and unmatched queries return nothing', () => {
    expect(keywordRank(recipes, 'please make me something', 10)).toEqual([]);
    expect(keywordRank(recipes, 'sushi', 10)).toEqual([]);
    expect(keywordRank([], 'pasta', 10)).toEqual([]);
  });

  it('exact matches outrank synonym matches; whole-word only', () => {
    const ranked = keywordRank(recipes, 'pastas', 10);
    expect(ranked[0]?.recipe.title).toBe('Tomato Pasta');
    // "egg" must not surface eggplant.
    expect(keywordRank(recipes, 'egg', 10)).toEqual([]);
  });

  it('allergy, dietary, and time constraints filter before ranking', () => {
    // Chicken soup is filtered; pasta still matches via the noodle synonym.
    expect(
      keywordRank(recipes, 'noodle soup', 10, { allergies: ['chicken'] }).map(
        (r) => r.recipe.title
      )
    ).not.toContain('Chicken Noodle Soup');
    const meatless = keywordRank(recipes, 'quick meatless dinner', 10);
    expect(meatless.map((r) => r.recipe.title)).not.toContain('Chicken Noodle Soup');
    // Explicit max minutes and query intent combine by taking the smaller.
    expect(
      keywordRank(recipes, 'pasta', 10, { maxTotalMinutes: 10 })
    ).toEqual([]);
    // No time cap: pasta first, noodle soup second via the synonym.
    expect(
      keywordRank(recipes, 'pasta', 10, { maxTotalMinutes: null })[0]?.recipe.title
    ).toBe('Tomato Pasta');
  });

  it('phrase-in-title boost and topK slicing apply', () => {
    const ranked = keywordRank(recipes, 'tomato pasta', 1);
    expect(ranked).toHaveLength(1);
    expect(ranked[0]?.recipe.title).toBe('Tomato Pasta');
    expect(ranked[0]?.score).toBeGreaterThan(3);
  });
});
