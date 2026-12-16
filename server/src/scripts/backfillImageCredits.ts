/**
 * Backfill creator/licence metadata for existing Wikimedia recipe images.
 *
 * Dry-run by default (no writes):
 *   npx tsx src/scripts/backfillImageCredits.ts
 * Apply after reviewing the dry-run output:
 *   npx tsx src/scripts/backfillImageCredits.ts --apply
 *
 * The image URL itself is never changed. The Commons filename is derived
 * from the stored upload.wikimedia.org URL, then extmetadata is fetched
 * from the Commons API. Recipes whose credit is already complete, whose
 * filename cannot be derived, or whose file is not on Commons are skipped
 * and reported. Idempotent.
 */
import 'dotenv/config';
import { connectDB, disconnectDB } from '../config/db';
import { logger } from '../config/logger';
import { Recipe } from '../models/Recipe';
import { normalizeImageCredit } from '../utils/imageSource';

export function commonsFilenameFromUrl(imageUrl: string): string | null {
  try {
    const url = new URL(imageUrl);
    if (url.hostname !== 'upload.wikimedia.org') return null;
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts.length < 2) return null;
    return (parts.includes('thumb') ? parts[parts.length - 2] : parts[parts.length - 1]) ?? null;
  } catch {
    return null;
  }
}

async function fetchCredit(filename: string) {
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    titles: `File:${filename}`,
    prop: 'imageinfo',
    iiprop: 'url|extmetadata',
  });
  const resp = await fetch(`https://commons.wikimedia.org/w/api.php?${params}`, {
    headers: { 'User-Agent': 'MealMate/0.1 (image credit backfill)' },
  });
  if (!resp.ok) return null;
  const data = (await resp.json()) as {
    query?: { pages?: Record<string, {
      title?: string;
      missing?: string;
      imageinfo?: Array<{
        descriptionurl?: string;
        extmetadata?: Record<string, { value?: string }>;
      }>;
    }> };
  };
  const page = Object.values(data.query?.pages ?? {})[0];
  const info = page?.imageinfo?.[0];
  if (!page || page.missing !== undefined || !info) return null;
  const meta = (key: string) => info.extmetadata?.[key]?.value;
  return normalizeImageCredit({
    title: filename,
    creator: meta('Artist') ?? meta('Credit'),
    license: meta('LicenseShortName'),
    licenseUrl: meta('LicenseUrl'),
    sourceUrl: info.descriptionurl,
  });
}

async function main() {
  const apply = process.argv.includes('--apply');
  await connectDB();
  const docs = await Recipe.find({
    imageSource: 'wikimedia',
    $or: [
      { imageCredit: { $exists: false } },
      { 'imageCredit.creator': { $exists: false } },
      { 'imageCredit.license': { $exists: false } },
      { 'imageCredit.sourceUrl': { $exists: false } },
    ],
  }).lean();
  logger.info({ count: docs.length, apply }, 'image-credit backfill candidates');

  let updated = 0;
  let skipped = 0;
  for (const doc of docs) {
    const filename = doc.imageUrl ? commonsFilenameFromUrl(doc.imageUrl) : null;
    if (!filename) {
      logger.warn({ id: doc._id, title: doc.title }, 'skipping: cannot derive Commons filename');
      skipped += 1;
      continue;
    }
    const credit = await fetchCredit(filename);
    if (!credit?.sourceUrl) {
      logger.warn({ id: doc._id, title: doc.title, filename }, 'skipping: no Commons metadata');
      skipped += 1;
      continue;
    }
    logger.info(
      { id: doc._id, title: doc.title, credit, apply },
      apply ? 'updating image credit' : 'dry-run: would update image credit'
    );
    if (apply) {
      // Conditional on the image not having changed since the read.
      const result = await Recipe.updateOne(
        { _id: doc._id, imageUrl: doc.imageUrl },
        { $set: { imageCredit: credit }, $inc: { __v: 1 } }
      );
      if (result.modifiedCount === 0) {
        skipped += 1;
        continue;
      }
    }
    updated += 1;
  }
  logger.info({ updated, skipped, total: docs.length, apply }, 'image-credit backfill complete');
  await disconnectDB();
}

if (require.main === module) {
  main().catch((err) => {
    logger.error({ err }, 'image-credit backfill crashed');
    process.exit(1);
  });
}
