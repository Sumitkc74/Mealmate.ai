/**
 * Where a recipe image came from, derived from its URL host.
 *
 * The AI service fetches real dish photos from Wikipedia/Wikimedia and
 * falls back to Pollinations.AI-generated images; users may also paste
 * their own image URLs. Wikimedia photos are CC-licensed and require
 * attribution, so the source is recorded on the recipe at write time
 * and shown with the photo. Stored image URLs are always remote now,
 * so the origin is always derivable; a legacy cached `/static/...` URL
 * (from before the cache-only change) no longer carries its origin, so
 * it reports nothing here — the client falls back to a generic
 * cached-image note for those.
 */
export type ImageSource = 'wikimedia' | 'pollinations' | 'user';

const WIKIMEDIA_HOSTS = new Set([
  'upload.wikimedia.org',
  'commons.wikimedia.org',
  'en.wikipedia.org',
]);

export function deriveImageSource(imageUrl: string | null | undefined): ImageSource | undefined {
  if (!imageUrl || typeof imageUrl !== 'string') return undefined;
  // Already a cached local path: the origin was rewritten away.
  if (imageUrl.startsWith('/static/') || imageUrl.startsWith('/')) return undefined;
  let host: string;
  try {
    host = new URL(imageUrl).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  if (WIKIMEDIA_HOSTS.has(host)) return 'wikimedia';
  if (host === 'image.pollinations.ai') return 'pollinations';
  return 'user';
}


export interface ImageCreditInput {
  title?: string | null;
  creator?: string | null;
  license?: string | null;
  licenseUrl?: string | null;
  license_url?: string | null;
  sourceUrl?: string | null;
  source_url?: string | null;
}

function cleanCreditText(value: string | null | undefined, limit: number): string | undefined {
  if (!value) return undefined;
  const text = value.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, limit) : undefined;
}

function cleanHttpsUrl(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' ? url.toString().slice(0, 1000) : undefined;
  } catch {
    return undefined;
  }
}

/** Normalize AI-service (snake_case) or client (camelCase) credit metadata. */
export function normalizeImageCredit(input: ImageCreditInput | null | undefined) {
  if (!input) return undefined;
  const credit = {
    title: cleanCreditText(input.title, 300),
    creator: cleanCreditText(input.creator, 300),
    license: cleanCreditText(input.license, 100),
    licenseUrl: cleanHttpsUrl(input.licenseUrl ?? input.license_url),
    sourceUrl: cleanHttpsUrl(input.sourceUrl ?? input.source_url),
  };
  return Object.values(credit).some(Boolean) ? credit : undefined;
}
