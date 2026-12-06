import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Recipe } from '../models/Recipe';
import { IMAGE_CACHE_DIR } from './imageCache';
import { deriveImageSource } from '../utils/imageSource';
import { logger } from '../config/logger';
import { recordImageRepairRun } from './opsStatus';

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
 *
 * A second pass (normalizePollinationsImageUrls, run after the server
 * starts listening so it never blocks startup) strips query strings off
 * stored Pollinations URLs: the bare prompt URL
 * `https://image.pollinations.ai/prompt/<prompt>` is the form proven to
 * load, while the `?width=…&height=…&nologo=…&seed=…` form flakily
 * answers 402 on Pollinations' anonymous endpoint. A URL is only
 * rewritten after the bare form is verified to load (GET, 10s timeout —
 * HEAD is not proof: Pollinations answers HEAD 200 even for images whose
 * GET 402s); if it does not, the original is left alone and logged as
 * still-broken. Also idempotent: a bare URL has nothing to strip.
 */

const LEGACY_PREFIX = '/static/recipe-images/';
const LEGACY_FILENAME = /^[0-9a-f]{24}\.(jpg|png|webp|gif)$/;
const POLLINATIONS_HOST = 'image.pollinations.ai';
const CHECK_TIMEOUT_MS = 10_000;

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
  // Bare prompt URL, no query params: this is the form proven to load on
  // Pollinations' anonymous endpoint. The watermark returns with it;
  // reliability beats the watermark.
  return `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}`;
}

/**
 * Repair recipes whose image points at a file on the server disk, and
 * record the run for the admin operations page. The record merges
 * into the shared image-repair row (the normalize pass keeps its own
 * counts there too) and never throws, so it cannot break the repair.
 */
export async function repairLegacyRecipeImages(): Promise<{
  checked: number;
  repaired: number;
  skipped: number;
}> {
  try {
    const result = await repairLegacyRecipeImagesRun();
    await recordImageRepairRun(
      {
        legacyChecked: result.checked,
        repaired: result.repaired,
        skipped: result.skipped,
      },
      false
    );
    return result;
  } catch (err) {
    await recordImageRepairRun({}, true);
    throw err;
  }
}

async function repairLegacyRecipeImagesRun(): Promise<{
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
    // Conditional on imageUrl unchanged since read + __v bump (pending
    // suggestion staleness must see the change).
    const updated = await Recipe.updateOne(
      { _id: doc._id, imageUrl },
      { $set: { imageUrl: fresh, imageSource: deriveImageSource(fresh) }, $inc: { __v: 1 } }
    );
    if (updated.modifiedCount === 0) {
      skipped += 1;
      continue;
    }
    logger.info(
      { id: doc._id, title: doc.title, before: doc.imageUrl, after: fresh },
      'imageRepair: rewrote missing-file legacy image URL'
    );
    repaired += 1;
  }
  return { checked: docs.length, repaired, skipped };
}

/**
 * Strip the query string off a Pollinations image URL. Non-Pollinations
 * URLs, bare Pollinations URLs, and unparseable values pass through
 * unchanged.
 */
export function stripPollinationsQuery(imageUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(imageUrl);
  } catch {
    return imageUrl;
  }
  if (parsed.hostname.toLowerCase() !== POLLINATIONS_HOST) return imageUrl;
  if (!parsed.search) return imageUrl;
  parsed.search = '';
  return parsed.toString();
}

async function urlLoads(url: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
  try {
    // GET, not HEAD: Pollinations answers HEAD 200 even for images whose
    // GET 402s (HEAD never triggers generation), so only GET proves the
    // image loads. The body is cancelled once the status is known, so no
    // image bytes are downloaded.
    const resp = await fetch(url, { signal: controller.signal });
    const ok = resp.ok;
    await resp.body?.cancel().catch(() => undefined);
    return ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Second repair pass: normalize stored Pollinations URLs to the bare
 * prompt form. For each recipe whose imageUrl is a Pollinations URL with
 * a query string, HEAD the bare form; rewrite only when it loads (2xx).
 * A bare form that does not load leaves the original alone and is logged
 * as still-broken. Runs after the server starts listening (see server.ts)
 * so network checks never block startup. Idempotent: a bare URL has
 * nothing to strip, so re-runs are no-ops.
 *
 * Records the run for the admin operations page (merged into the shared
 * image-repair row; the record never throws).
 */
export async function normalizePollinationsImageUrls(): Promise<{
  checked: number;
  normalized: number;
  stillBroken: number;
}> {
  try {
    const result = await normalizePollinationsImageUrlsRun();
    await recordImageRepairRun(
      {
        normalizeChecked: result.checked,
        normalized: result.normalized,
        stillBroken: result.stillBroken,
      },
      false
    );
    return result;
  } catch (err) {
    await recordImageRepairRun({}, true);
    throw err;
  }
}

async function normalizePollinationsImageUrlsRun(): Promise<{
  checked: number;
  normalized: number;
  stillBroken: number;
}> {
  const docs = await Recipe.find({
    imageUrl: { $regex: '^https://image\\.pollinations\\.ai/prompt/.*\\?' },
  })
    .select('_id title imageUrl')
    .lean();
  let normalized = 0;
  let stillBroken = 0;
  await Promise.allSettled(
    docs.map(async (doc) => {
      const imageUrl = doc.imageUrl;
      if (!imageUrl) return;
      const bare = stripPollinationsQuery(imageUrl);
      if (bare === imageUrl) return;
      if (await urlLoads(bare)) {
        const updated = await Recipe.updateOne(
          { _id: doc._id, imageUrl },
          { $set: { imageUrl: bare, imageSource: deriveImageSource(bare) }, $inc: { __v: 1 } }
        );
        if (updated.modifiedCount === 0) {
          stillBroken += 1;
          return;
        }
        logger.info(
          { id: doc._id, title: doc.title, before: imageUrl, after: bare },
          'imageRepair: normalized Pollinations image URL to bare form'
        );
        normalized += 1;
      } else {
        logger.warn(
          { id: doc._id, title: doc.title, imageUrl, bare },
          'imageRepair: bare Pollinations URL does not load, leaving original'
        );
        stillBroken += 1;
      }
    })
  );
  return { checked: docs.length, normalized, stillBroken };
}
