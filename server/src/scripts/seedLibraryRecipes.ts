/**
 * Seed the shared recipe library with the curated recipes in
 * `libraryRecipes.json`, `libraryRecipes2.json`,
 * `libraryRecipes3.json`, `libraryRecipes4.json` and
 * `libraryRecipes5.json` (full records:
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
 * checks, Dec 24, 2026) was added to the live library on
 * Dec 24-25, 2026: all 70 seed recipes are live (100 recipes total,
 * including 30 older ones that predate these files). A few seed
 * recipes are regional variants of those older live recipes (e.g.
 * "Nepali Aloo Tama" alongside the older "Aloo Tama", "Israeli
 * Shakshuka" alongside "Shakshuka"); the seed files themselves hold
 * no exact or same-dish duplicates, and validation below rejects
 * both, plus double-encoded (mojibake) text, so a future batch
 * cannot quietly reintroduce either problem.
 *
 * `libraryRecipes4.json` (+6 genuinely quick recipes, total time
 * 15 minutes or less — the first three files had none — with
 * Wikimedia Commons photos whose file pages were checked for
 * creator and licence, Dec 27, 2026) is NOT live yet: seeding is
 * insert-only and the owner applies it deliberately, so nothing
 * here adds these to the live library by itself.
 *
 * `libraryRecipes5.json` (+6 quick mains, total time 20 minutes or
 * less — 2 chicken, 2 fish, 2 plant-based; the earlier files' quick
 * recipes were salads, snacks and drinks, not mains — with
 * Wikimedia Commons photos whose creator and licence were verified
 * via the Commons API and HEAD-checked, Dec 27, 2026) is likewise
 * NOT live yet, for the same insert-only reason.
 */
import 'dotenv/config';
import { existsSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { z } from 'zod';
import { Recipe, COMMUNITY_OWNER_ID, slugifyRecipeTitle } from '../models/Recipe';
import { findDietaryConflict } from '../utils/dietary';
import { createRecipeSchema } from '../validators/recipeSchemas';

export const LIBRARY_RECIPE_FILES = [
  'libraryRecipes.json',
  'libraryRecipes2.json',
  'libraryRecipes3.json',
  'libraryRecipes4.json',
  'libraryRecipes5.json',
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
 * Double-encoded UTF-8 (mojibake): text that was decoded as Latin-1 /
 * Windows-1252 and re-encoded, e.g. "Provençal" arriving as
 * "ProvenÃ§al", "180°C" as "180Â°C", a curly quote as "â€™", or the
 * U+FFFD replacement character. The seed files are clean UTF-8; this
 * guard keeps a garbled batch (the live library picked up a few such
 * fields through a CSV import) from being seeded as-is. Correct
 * accented text ("Provençal", "180°C", "©") does not match.
 */
const MOJIBAKE_PATTERN = /\u00c3[\u0080-\u00bf]|\u00e2\u20ac|\u00c2[\u00b0\u00a9\u00b1]|\ufffd/;

function findMojibake(value: unknown): string | null {
  if (typeof value === 'string') {
    return MOJIBAKE_PATTERN.test(value) ? value : null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findMojibake(item);
      if (found) return found;
    }
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) {
      const found = findMojibake(item);
      if (found) return found;
    }
  }
  return null;
}

/**
 * The dish a title names, with its leading cuisine word dropped:
 * "Nepali Aloo Tama" (cuisine "nepali") and "Aloo Tama" both reduce
 * to "aloo-tama", and "Israeli Shakshuka" to "shakshuka". Variants
 * that differ beyond the cuisine word stay distinct ("Moroccan
 * Vegetable Tagine" vs "Moroccan Chickpea Tagine").
 */
function coreDishTitle(recipe: LibraryRecipe): string {
  const title = slugifyRecipeTitle(recipe.title);
  const cuisine = recipe.cuisine ? slugifyRecipeTitle(recipe.cuisine) : '';
  if (cuisine && title.startsWith(`${cuisine}-`)) {
    return title.slice(cuisine.length + 1);
  }
  return title;
}

/**
 * Dietary tags that make a checkable promise about the ingredient
 * list. A seed recipe carrying one must actually satisfy it, using
 * the same hard-constraint term lists the app enforces at search
 * time (`utils/dietary`), so a "vegan" library recipe can never
 * quietly list dried shrimp and a "gluten-free" one wheat bread or
 * regular soy sauce (both found and fixed Dec 25, 2026).
 */
const CHECKABLE_DIETARY_TAGS = ['vegan', 'vegetarian', 'gluten-free', 'dairy-free'];

/**
 * Ingredient names whose plain reading is dietary-safe but which a
 * term matcher would misread: naturally gluten-free flours (the
 * generic "flour" term means wheat flour), explicitly gluten-free
 * breads, and plant "butters"/beans that are not dairy. Normalised
 * away before the conflict check only; the stored name is unchanged.
 * Note the search-time matcher still sees the raw names, so e.g. a
 * chickpea-flour recipe is correctly tagged gluten-free here yet is
 * excluded by a gluten-free search filter — a matcher limitation,
 * not a data error.
 */
function dietaryCheckName(name: string): string {
  return name
    .toLowerCase()
    .replace(
      /\b(chickpea|maize|corn|rice|almond|coconut|tapioca|buckwheat|sorghum|teff) flour\b/g,
      '$1'
    )
    .replace(/\bgluten-free (crusty )?(bread|pita breads?|pita)\b/g, 'gluten-free serving')
    .replace(/\bpeanut butter\b/g, 'peanut')
    .replace(/\bbutter beans?\b/g, 'beans');
}

/**
 * Per-serving nutrition plausibility: reference ranges wide enough
 * for any real dish (the first 70 seed recipes span 210–780 kcal,
 * sodium 40–1420 mg) but tight enough to catch a misplaced decimal
 * or a per-recipe total entered as per-serving. The Atwater check
 * (4/4/9 kcal per gram of protein/carbs/fat) allows rounding and
 * fibre effects; the seed data's largest deviation is 26 kcal.
 */
function checkNutritionPlausibility(recipe: LibraryRecipe): void {
  const n = recipe.nutrition ?? {};
  const ranges = {
    calories: [20, 1500],
    protein: [0, 120],
    carbs: [0, 200],
    fat: [0, 120],
    fiber: [0, 60],
    sugar: [0, 120],
    sodium: [0, 3000],
  } as const;
  for (const [field, [min, max]] of Object.entries(ranges)) {
    const value = n[field as keyof typeof ranges];
    if (value === undefined || value < min || value > max) {
      throw new Error(
        `${recipe.title}: nutrition.${field}=${value} is outside the plausible ` +
          `per-serving range ${min}–${max}`
      );
    }
  }
  if ((n.fiber ?? 0) > (n.carbs ?? 0) + 1 || (n.sugar ?? 0) > (n.carbs ?? 0) + 1) {
    throw new Error(
      `${recipe.title}: fiber/sugar cannot exceed total carbs ` +
        `(carbs ${n.carbs}g, fiber ${n.fiber}g, sugar ${n.sugar}g)`
    );
  }
  const atwater = 4 * (n.protein ?? 0) + 4 * (n.carbs ?? 0) + 9 * (n.fat ?? 0);
  if (Math.abs(atwater - (n.calories ?? 0)) > Math.max(60, 0.2 * (n.calories ?? 0))) {
    throw new Error(
      `${recipe.title}: calories ${n.calories} do not match protein/carbs/fat ` +
        `(Atwater estimate ${atwater} kcal)`
    );
  }
}

/**
 * Validate the seed data exactly as the API would, plus the library
 * rules above, uniqueness of slug/title/dish within the file, clean
 * (not double-encoded) text, dietary tags that match the ingredient
 * list, and plausible per-serving nutrition. Throws on the first
 * problem so a bad seed can never reach the database.
 */
export function validateLibraryRecipes(data: unknown): LibraryRecipe[] {
  const recipes = z.array(libraryRecipeSchema).min(1).parse(data);
  const slugs = new Set<string>();
  const titles = new Set<string>();
  const coreTitles = new Map<string, string>();
  for (const recipe of recipes) {
    if (slugs.has(recipe.slug)) throw new Error(`Duplicate slug in seed data: ${recipe.slug}`);
    slugs.add(recipe.slug);
    const normalizedTitle = slugifyRecipeTitle(recipe.title);
    if (titles.has(normalizedTitle)) {
      throw new Error(`Duplicate title in seed data: ${recipe.title}`);
    }
    titles.add(normalizedTitle);
    const coreTitle = coreDishTitle(recipe);
    const sameDish = coreTitles.get(coreTitle);
    if (sameDish) {
      throw new Error(
        `Duplicate dish in seed data: "${recipe.title}" and "${sameDish}" ` +
          `both reduce to "${coreTitle}" once the cuisine prefix is dropped`
      );
    }
    coreTitles.set(coreTitle, recipe.title);
    const garbled = findMojibake(recipe);
    if (garbled) {
      throw new Error(
        `${recipe.title}: text looks double-encoded (mojibake): "${garbled.slice(0, 80)}"`
      );
    }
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
    checkNutritionPlausibility(recipe);
    const dietaryTags = recipe.tags.filter((tag) =>
      CHECKABLE_DIETARY_TAGS.includes(tag.toLowerCase())
    );
    if (dietaryTags.length > 0) {
      const conflict = findDietaryConflict(
        recipe.ingredients.map((ingredient) => dietaryCheckName(ingredient.name)),
        dietaryTags
      );
      if (conflict) {
        throw new Error(
          `${recipe.title}: tagged ${conflict.preference} but ingredient ` +
            `"${conflict.ingredient}" breaks that rule`
        );
      }
    }
    const ingredientNames = recipe.ingredients.map((ingredient) =>
      ingredient.name.toLowerCase().trim()
    );
    if (new Set(ingredientNames).size !== ingredientNames.length) {
      throw new Error(`${recipe.title}: duplicate ingredient in seed data`);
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
