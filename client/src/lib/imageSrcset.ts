/**
 * Wikimedia thumbnail URLs for responsive recipe images.
 *
 * Stored image URLs are usually 1280px Wikimedia thumbnails, far larger
 * than a recipe card needs. Wikimedia only serves a fixed set of
 * thumbnail widths (250, 330, 500, 960, 1280, 1920 — others return
 * HTTP 400), so callers must pass widths from that set.
 *
 * Only upload.wikimedia.org raster images are rewritten; anything else
 * (Pollinations, proxied, data URLs) returns undefined and the caller
 * keeps the original src with no srcset.
 */
const THUMB_WIDTHS = new Set([250, 330, 500, 960, 1280, 1920]);

export function wikimediaThumbUrl(
  url: string | null | undefined,
  width: number
): string | undefined {
  if (!url || !THUMB_WIDTHS.has(width)) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.hostname.toLowerCase() !== 'upload.wikimedia.org') return undefined;

  // Already a thumbnail: .../thumb/a/ab/File.jpg/1280px-File.jpg
  const thumb = parsed.pathname.match(/^(\/wikipedia\/[^/]+\/thumb\/.+\/)\d+px-([^/]+)$/);
  if (thumb) {
    return `${parsed.origin}${thumb[1]}${width}px-${thumb[2]}`;
  }

  // Original: .../a/ab/File.jpg -> .../thumb/a/ab/File.jpg/<w>px-File.jpg
  const original = parsed.pathname.match(
    /^(\/wikipedia\/[^/]+\/)([0-9a-f]\/[0-9a-f]{2}\/)([^/]+\.(?:jpe?g|png|webp|gif))$/i
  );
  if (original) {
    return `${parsed.origin}${original[1]}thumb/${original[2]}${original[3]}/${width}px-${original[3]}`;
  }

  return undefined;
}

export function wikimediaSrcSet(
  url: string | null | undefined,
  widths: number[]
): string | undefined {
  const entries = widths
    .map((width) => {
      const thumb = wikimediaThumbUrl(url, width);
      return thumb ? `${thumb} ${width}w` : null;
    })
    .filter((entry): entry is string => entry !== null);
  return entries.length > 0 ? entries.join(', ') : undefined;
}
