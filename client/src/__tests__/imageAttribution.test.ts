import { describe, it, expect } from 'vitest';
import { getImageAttribution } from '../lib/imageAttribution';

describe('getImageAttribution', () => {
  it('shows specific creator and licence from stored credit metadata', () => {
    const a = getImageAttribution(
      'https://upload.wikimedia.org/wikipedia/commons/thumb/1/2/Kwati_2.jpg/1280px-Kwati_2.jpg',
      'wikimedia',
      {
        creator: 'Jane & Co',
        license: 'CC BY 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
        sourceUrl: 'https://commons.wikimedia.org/wiki/File:Kwati_2.jpg',
      }
    );
    expect(a?.label).toContain('Jane & Co');
    expect(a?.label).toContain('CC BY 4.0');
    expect(a?.href).toBe('https://commons.wikimedia.org/wiki/File:Kwati_2.jpg');
  });

  it('legacy Wikimedia image links the file page without claiming a licence', () => {
    const a = getImageAttribution(
      'https://upload.wikimedia.org/wikipedia/commons/thumb/1/2/Kwati_2.jpg/1280px-Kwati_2.jpg',
      'wikimedia'
    );
    expect(a?.label).toContain('see file page for creator and licence');
    expect(a?.label).not.toContain('CC BY-SA');
    expect(a?.href).toBe('https://commons.wikimedia.org/wiki/File:Kwati_2.jpg');
  });

  it('attributes a recorded Pollinations source', () => {
    const a = getImageAttribution('/static/recipe-images/abc.jpg', 'pollinations');
    expect(a?.label).toContain('Pollinations.AI');
    expect(a?.href).toBe('https://pollinations.ai');
  });

  it('derives Wikimedia from the URL when no source is recorded', () => {
    const a = getImageAttribution('https://upload.wikimedia.org/wikipedia/commons/1/2/dish.jpg');
    expect(a?.label).toContain('Wikimedia Commons');
  });

  it('derives Pollinations from the URL when no source is recorded', () => {
    const a = getImageAttribution('https://image.pollinations.ai/prompt/a%20bowl%20of%20soup');
    expect(a?.label).toContain('Pollinations.AI');
  });

  it('returns a generic cached-image note for a local path with no recorded source', () => {
    const a = getImageAttribution('/static/recipe-images/abc.jpg');
    expect(a?.label).toContain('cached by MealMate');
    expect(a?.href).toBe('/attributions');
  });

  it('returns null for user-provided images and for no image', () => {
    expect(getImageAttribution('https://example.com/dish.jpg', 'user')).toBeNull();
    expect(getImageAttribution('https://example.com/dish.jpg')).toBeNull();
    expect(getImageAttribution(undefined)).toBeNull();
  });
});
