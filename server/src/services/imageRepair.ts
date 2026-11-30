import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Recipe } from '../models/Recipe';
import { IMAGE_CACHE_DIR } from './imageCache';
import { deriveImageSource } from '../utils/imageSource';
import { logger } from '../config/logger';

/**
 * Repair recipes whose image points at a file on the server disk.
 *
 * Before the image-cache change, generated recipes stored a local
 * `/static/recipe-images/<hash>.<ext>` path as their `imageUrl`. The disk
 * is only a cache — every deploy wipes it — so those stored URLs dangle
 * (the image 404s) and the original remote URL is unrecoverable.
 *
 * This repair runs once at server boot: for every recipe with a legacy
 * local image path, it checks whether the file still exists on disk.
 * If it does, the recipe is left alone. If it is gone, the recipe's
 * `imageUrl` is rewritten in MongoDB (the persistent store) to a
 * Pollinations URL built from the recipe's title, in the same prompt
 * style the AI service uses for generated images. The rewrite is
 * idempotent: after it, the URL no longer matches the legacy prefix, so
 * re-runs are no-ops. It never touches a recipe whose cached file still
 * exists, and never touches an already-remote URL.
 */

const LEGACY_PREFIX = '/static/recipe-images/';
const LEGACY_FILENAME = /^[0-9a-f]{24}\.(jpg|png|webp|gif)$/;

/** Pollinations URL in the same shape the AI service builds (see ai-service/app/recipe_gen.py). */
export function pollinationsUrlFor(
  title: string,
  cuisine?: string,
  ingredientNames?: string[]
): string {
  const descriptors: string[] = [title.trim()];
  if (cuisine?.trim()) descriptors.push(`${cuisine.trim()} cuisine`);
  const first = (ingredientNames ?? []).find((n) => n && n.trim().length >= 3);
  if (first) descriptors.push(first.trim());
  descriptors.push('food photography, professional plating, top down, natural light');
  const prompt = descriptors.join(', ');
  const encoded = encodeURIComponent(prompt);
  // Deterministic seed from the full prompt so re-runs build the same URL.
  const seed =
    Math.abs(parseInt(createHash('sha1').update(prompt.toLowerCase()).digest('hex').slice(0, 8), 16)) %
    100_000;
  return `https://image.pollinations.ai/prompt/${encoded}?width=600&height=400&nologo=true&seed=${seed}`;
}

export async function repairLegacyRecipeImages(): Promise<{
  checked: number;
  repaired: number;
  skipped: number;
}> {
  const docs = await Recipe.find({ imageUrl: { $regex: '^/static/recipe-images/' } })
    .select('_id title cuisine ingredients imageUrl')
    .lean();
  let repaired = 0;
  let skipped = 0;
  for (const doc of docs) {
    const imageUrl = doc.imageUrl;
    if (!imageUrl) {
      skipped += 1;
      continue;
    }
    const filename = imageUrl.slice(LEGACY_PREFIX.length);
    if (!LEGACY_FILENAME.test(filename)) {
      logger.warn({ id: doc._id, imageUrl }, 'imageRepair: unexpected legacy image path, skipping');
      skipped += 1;
      continue;
    }
    const onDisk = await fs
      .stat(path.join(IMAGE_CACHE_DIR, filename))
      .then((s) => s.isFile())
      .catch(() => false);
    if (onDisk) {
      skipped += 1;
      continue;
    }
    const fresh = pollinationsUrlFor(
      doc.title,
      doc.cuisine,
      (doc.ingredients ?? []).map((i: { name: string }) => i.name)
    );
    await Recipe.updateOne(
      { _id: doc._id },
      { $set: { imageUrl: fresh, imageSource: deriveImageSource(fresh) } }
    );
    logger.info(
      { id: doc._id, title: doc.title, before: doc.imageUrl, after: fresh },
      'imageRepair: rewrote missing-file legacy image URL'
    );
    repaired += 1;
  }
  return { checked: docs.length, repaired, skipped };
}
