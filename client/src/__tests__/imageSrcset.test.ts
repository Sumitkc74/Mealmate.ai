import { describe, expect, it } from 'vitest';
import { wikimediaSrcSet, wikimediaThumbUrl } from '@/lib/imageSrcset';

const THUMB =
  'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/Vegan_teriyaki_rice_%28M%29.jpg/1280px-Vegan_teriyaki_rice_%28M%29.jpg';

describe('wikimediaThumbUrl', () => {
  it('rewrites the width of an existing thumbnail', () => {
    expect(wikimediaThumbUrl(THUMB, 500)).toBe(
      'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/Vegan_teriyaki_rice_%28M%29.jpg/500px-Vegan_teriyaki_rice_%28M%29.jpg'
    );
  });

  it('builds a thumbnail from an original URL', () => {
    expect(
      wikimediaThumbUrl('https://upload.wikimedia.org/wikipedia/commons/a/a1/Momo_nepal.jpg', 330)
    ).toBe(
      'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Momo_nepal.jpg/330px-Momo_nepal.jpg'
    );
  });

  it('rejects widths Wikimedia does not serve', () => {
    expect(wikimediaThumbUrl(THUMB, 400)).toBeUndefined();
    expect(wikimediaThumbUrl(THUMB, 800)).toBeUndefined();
  });

  it('leaves non-Wikimedia URLs alone', () => {
    expect(wikimediaThumbUrl('https://image.pollinations.ai/prompt/momo', 500)).toBeUndefined();
    expect(wikimediaThumbUrl(undefined, 500)).toBeUndefined();
    expect(wikimediaThumbUrl('not a url', 500)).toBeUndefined();
  });
});

describe('wikimediaSrcSet', () => {
  it('builds a srcset from allowed widths', () => {
    expect(wikimediaSrcSet(THUMB, [330, 500])).toContain('330w');
    expect(wikimediaSrcSet(THUMB, [330, 500])).toContain('500w');
  });

  it('returns undefined for non-Wikimedia URLs', () => {
    expect(wikimediaSrcSet('https://example.com/a.jpg', [330])).toBeUndefined();
  });
});
