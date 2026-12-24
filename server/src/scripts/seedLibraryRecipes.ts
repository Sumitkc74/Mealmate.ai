/**
 * Seed the shared recipe library with the curated recipes in
 * `libraryRecipes.json`, `libraryRecipes2.json` and
 * `libraryRecipes3.json` (full records:
 * ingredients with quantities, instructions, nutrition and a
 * Wikimedia Commons photo with credit). Pass `--file <name>` to
 * seed only one of them.
 *
 * The 30 recipes already in the live library were created directly in
 * the production database, not from a repo seed file, so this script is
 * the repo-side source for new library additions. It never writes
 * unless `--apply` is passed:
 *
 *   Dry-run (validate + report only, no DB connection):
 *     npx tsx src/scripts/seedLibraryRecipes.ts
 *   Apply (requires MONGO_URI in env, upserts by slug):
 *     npx tsx src/scripts/seedLibraryRecipes.ts --apply
 *   or, where dev dependencies are not installed, after `npm run build`:
 *     node dist/scripts/seedLibraryRecipes.js --apply
 *
 * Insert-only: a recipe already in the database (seeded or not) is
 * skipped and reported, never overwritten — after seeding, the
 * database copy is edited in the app like any other recipe, and a
 * re-seed must not undo those edits. Deliberate content updates are
 * made in the app (or by deleting the copy and re-seeding).
 *
 * `libraryRecipes3.json` (+30 vegan/vegetarian international recipes,
 * Wikimedia Commons photos verified via the Commons API with HEAD
 * checks, Dec 24, 2026) is prepared only: it is not in the live
 * library until someone deliberately runs this script with `--apply`
 * (use `--file libraryRecipes3.json` to seed just that batch).
 */
import 'dotenv/config';
import { existsSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { z } from 'zod';
import { Recipe, COMMUNITY_OWNER_ID, slugifyRecipeTitle } from '../models/Recipe';
import { createRecipeSchema } from '../validators/recipeSchemas';

export const LIBRARY_RECIPE_FILES = [
  'libraryRecipes.json',
  'libraryRecipes2.json',
  'libraryRecipes3.json',
] as const;

// Beside this file under tsx (src/scripts); tsc does not copy JSON into
// dist, so the built script falls back to the source-tree copy.
function resolveDataPath(filename: string): string {
  const found = [
    resolve(__dirname, filename),
    resolve(__dirname, '../../src/scripts', filename),
  ].find((candidate) => existsSync(candidate));
  if (!found) throw new Error(`Library recipe data file not found: ${filename}`);
  return found;
}

const DATA_PATH = resolveDataPath(LIBRARY_RECIPE_FILES[0]);

const libraryRecipeSchema = createRecipeSchema.extend({
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'slug must be kebab-case'),
  // Library recipes must carry a real, attributable photo: a Wikimedia
  // Commons image (upload.wikimedia.org) with a complete credit.
  imageUrl: z.string().refine(
    (v) => {
      try {
        const url = new URL(v);
        return url.protocol === 'https:' && url.hostname === 'upload.wikimedia.org';
      } catch {
        return false;
      }
    },
    { message: 'imageUrl must be an https upload.wikimedia.org URL' }
  ),
  imageCredit: z.object({
    title: z.string().trim().min(1).max(300),
    creator: z.string().trim().min(1).max(300),
    license: z.string().trim().min(1).max(100),
    licenseUrl: z.string().refine((v) => v.startsWith('https://'), {
      message: 'licenseUrl must be https',
    }),
    sourceUrl: z.string().refine((v) => v.startsWith('https://commons.wikimedia.org/'), {
      message: 'sourceUrl must be a Commons file page',
    }),
  }),
});

export type LibraryRecipe = z.infer<typeof libraryRecipeSchema>;

/**
 * Validate the seed data exactly as the API would, plus the library
 * rules above and uniqueness of slug/title within the file. Throws on
 * the first problem so a bad seed can never reach the database.
 */
export function validateLibraryRecipes(data: unknown): LibraryRecipe[] {
  const recipes = z.array(libraryRecipeSchema).min(1).parse(data);
  const slugs = new Set<string>();
  const titles = new Set<string>();
  for (const recipe of recipes) {
    if (slugs.has(recipe.slug)) throw new Error(`Duplicate slug in seed data: ${recipe.slug}`);
    slugs.add(recipe.slug);
    const normalizedTitle = slugifyRecipeTitle(recipe.title);
    if (titles.has(normalizedTitle)) {
      throw new Error(`Duplicate title in seed data: ${recipe.title}`);
    }
    titles.add(normalizedTitle);
    for (const ingredient of recipe.ingredients) {
      if (ingredient.quantity === undefined || !ingredient.unit) {
        throw new Error(
          `${recipe.title}: ingredient "${ingredient.name}" needs a quantity and unit`
        );
      }
    }
    const nutrition = recipe.nutrition ?? {};
    for (const field of [
      'calories',
      'protein',
      'carbs',
      'fat',
      'fiber',
      'sugar',
      'sodium',
    ] as const) {
      if (nutrition[field] === undefined) {
        throw new Error(`${recipe.title}: nutrition.${field} is missing`);
      }
    }
  }
  return recipes;
}

export function loadLibraryRecipes(path: string = DATA_PATH): LibraryRecipe[] {
  return validateLibraryRecipes(JSON.parse(readFileSync(path, 'utf-8')) as unknown);
}

/** Load one of the bundled data files by name, e.g. `libraryRecipes2.json`. */
export function loadLibraryRecipeFile(filename: string): LibraryRecipe[] {
  return loadLibraryRecipes(resolveDataPath(basename(filename)));
}

/**
 * Load every bundled data file and validate them together, so a slug
 * or title duplicated across files is rejected before anything is
 * seeded, not just duplicates within one file.
 */
export function loadAllLibraryRecipes(
  filenames: readonly string[] = LIBRARY_RECIPE_FILES
): LibraryRecipe[] {
  const combined = filenames.flatMap(
    (filename) =>
      JSON.parse(readFileSync(resolveDataPath(basename(filename)), 'utf-8')) as unknown[]
  );
  return validateLibraryRecipes(combined);
}

function toMongoRecipe(recipe: LibraryRecipe) {
  const { slug, ...rest } = recipe;
  return {
    ...rest,
    slug,
    // Query updates bypass the pre-validate hook that maintains
    // normalizedTitle, so set it explicitly (unique-title index).
    normalizedTitle: slugifyRecipeTitle(recipe.title),
    imageSource: 'wikimedia' as const,
  };
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const fileFlag = process.argv.indexOf('--file');
  let recipes: LibraryRecipe[];
  if (fileFlag >= 0) {
    const filename = process.argv[fileFlag + 1];
    if (!filename)
      throw new Error('--file needs a data file name, e.g. --file libraryRecipes2.json');
    recipes = loadLibraryRecipeFile(filename);
  } else {
    recipes = loadAllLibraryRecipes();
  }
  if (!apply) {
    // No DB or env needed to validate: config/db and config/logger
    // validate MONGO_URI/JWT_SECRET at import time, so they are only
    // loaded on the apply path below.
    console.log(
      `Dry-run: ${recipes.length} library recipes valid, nothing written. ` +
        'Re-run with --apply (MONGO_URI set) to upsert them.'
    );
    for (const recipe of recipes) console.log(`  - ${recipe.title} (${recipe.slug})`);
    return;
  }

  const { connectDB, disconnectDB } = await import('../config/db');
  const { logger } = await import('../config/logger');
  try {
    logger.info(
      { count: recipes.length, titles: recipes.map((r) => r.title) },
      'seeding library recipes'
    );
    await connectDB();
    let upserted = 0;
    let skipped = 0;
    for (const recipe of recipes) {
      const doc = toMongoRecipe(recipe);
      const existing = await Recipe.findOne({
        $or: [{ slug: doc.slug }, { normalizedTitle: doc.normalizedTitle }],
      }).lean();
      if (existing) {
        logger.info(
          { title: recipe.title, slug: existing.slug },
          'skipping: already in the database (insert-only seed)'
        );
        skipped += 1;
        continue;
      }
      await Recipe.create({
        ...doc,
        source: 'seed',
        createdBy: COMMUNITY_OWNER_ID,
        archivedAt: null,
        deletionScheduledAt: null,
      });
      upserted += 1;
    }
    const total = await Recipe.countDocuments();
    logger.info({ inserted: upserted, skipped, total }, 'library seed complete');
  } finally {
    await disconnectDB();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('library seed failed:', err);
    process.exit(1);
  });
}
