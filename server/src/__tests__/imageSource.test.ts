import { deriveImageSource, normalizeImageCredit } from '../utils/imageSource';
import { commonsFilenameFromUrl } from '../scripts/backfillImageCredits';

describe('deriveImageSource', () => {
  it('identifies Wikimedia photo URLs', () => {
    expect(deriveImageSource('https://upload.wikimedia.org/wikipedia/commons/1/2/dish.jpg')).toBe('wikimedia');
    expect(deriveImageSource('https://commons.wikimedia.org/wiki/File:Dish.jpg')).toBe('wikimedia');
    expect(deriveImageSource('https://en.wikipedia.org/wiki/Dish')).toBe('wikimedia');
  });

  it('identifies Pollinations.AI generated images', () => {
    expect(deriveImageSource('https://image.pollinations.ai/prompt/a%20bowl%20of%20soup')).toBe('pollinations');
  });

  it('treats any other remote URL as user-provided', () => {
    expect(deriveImageSource('https://example.com/images/dish.jpg')).toBe('user');
    expect(deriveImageSource('https://images.unsplash.com/photo-123')).toBe('user');
  });

  it('returns undefined for cached local paths (origin rewritten away)', () => {
    expect(deriveImageSource('/static/recipe-images/abc123.jpg')).toBeUndefined();
    expect(deriveImageSource('/images/dish.jpg')).toBeUndefined();
  });

  it('returns undefined for missing or invalid URLs', () => {
    expect(deriveImageSource(undefined)).toBeUndefined();
    expect(deriveImageSource(null)).toBeUndefined();
    expect(deriveImageSource('')).toBeUndefined();
    expect(deriveImageSource('not a url')).toBeUndefined();
  });
});


describe('normalizeImageCredit', () => {
  it('maps snake_case AI credit, strips HTML, rejects non-https links', () => {
    expect(normalizeImageCredit({
      creator: '<a href="https://example.com">Jane</a>',
      license: 'CC0',
      license_url: 'javascript:alert(1)',
      source_url: 'https://commons.wikimedia.org/wiki/File:Dish.jpg',
    })).toEqual({
      title: undefined,
      creator: 'Jane',
      license: 'CC0',
      licenseUrl: undefined,
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Dish.jpg',
    });
  });
});

describe('commonsFilenameFromUrl', () => {
  it('derives filenames from original and thumbnail upload URLs', () => {
    expect(commonsFilenameFromUrl('https://upload.wikimedia.org/wikipedia/commons/1/2/Kwati_2.jpg')).toBe('Kwati_2.jpg');
    expect(commonsFilenameFromUrl('https://upload.wikimedia.org/wikipedia/commons/thumb/1/2/Kwati_2.jpg/1280px-Kwati_2.jpg')).toBe('Kwati_2.jpg');
    expect(commonsFilenameFromUrl('https://example.com/Kwati_2.jpg')).toBeNull();
  });
});
