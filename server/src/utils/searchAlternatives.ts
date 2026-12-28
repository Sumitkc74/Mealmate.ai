/**
 * Server-side "closest alternatives" relaxation for semantic search.
 *
 * Mirrors the kept/relaxed labelling the client already does in
 * `client/src/lib/recipeAlternatives.ts`, but the choice of *which*
 * non-safety preferences may be relaxed is now an explicit request
 * input — body `relax: ['time', 'cuisine', ...]` and/or the query
 * string `?relax=time,cuisine` (`?relax=none` for none) — instead of
 * always relaxing everything soft. The client sends the keys
 * `time`, `cuisine`, and `main-ingredient` (the ingredient named in
 * the search words, mandatory unless the caller explicitly chooses
 * to relax it); `difficulty`/`tag` are also accepted.
 *
 * Safety constraints are NEVER relaxable, even when the caller asks:
 * saved/request allergies and dietary preferences (hard diets such
 * as vegan/gluten-free and any named diet). Asking to relax one is
 * not an error — it is reported
 * back in `ignoredRelax` with a plain-English reason, and the
 * constraint stays fully enforced. Unknown keys are ignored the same
 * way, so a newer client cannot accidentally weaken screening by
 * sending a key this server does not understand.
 */
import { hardDietaryTerms, hasRequiredIngredients, withinMaxTotalMinutes } from './dietary';

export type RelaxableKey = 'time' | 'cuisine' | 'difficulty' | 'tag' | 'main-ingredient';

export interface IgnoredRelax {
  /** The key exactly as the caller sent it (trimmed). */
  key: string;
  reason: string;
}

export interface NormalizedRelax {
  /** Canonical non-safety keys the caller may relax. */
  applied: RelaxableKey[];
  /** Safety/unknown keys that were refused, with reasons. */
  ignored: IgnoredRelax[];
}

const RELAX_ALIASES: Record<string, RelaxableKey> = {
  time: 'time',
  'max-time': 'time',
  'max-total-time': 'time',
  'total-time': 'time',
  'prep-time': 'time',
  'max-prep-time': 'time',
  duration: 'time',
  quick: 'time',
  cuisine: 'cuisine',
  'main-ingredient': 'main-ingredient',
  'main-ingredients': 'main-ingredient',
  'required-ingredient': 'main-ingredient',
  'required-ingredients': 'main-ingredient',
  difficulty: 'difficulty',
  tag: 'tag',
  tags: 'tag',
};

const SAFETY_KEYS = new Set([
  'allergy',
  'allergies',
  'allergen',
  'allergens',
  'diet',
  'dietary',
  'dietary-preference',
  'dietary-preferences',
  'ingredient',
  'ingredients',
  'excluded-ingredient',
  'excluded-ingredients',
  'exclusions',
]);

function normalizeKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, '-')
    .replace(/-+/g, '-');
}

export function normalizeRelaxRequest(relax: string[] | undefined | null): NormalizedRelax {
  const applied: RelaxableKey[] = [];
  const ignored: IgnoredRelax[] = [];
  for (const rawEntry of relax ?? []) {
    // Accept comma-joined entries too ("time,cuisine"), the shape
    // the query-string form arrives in if it is forwarded as-is.
    for (const raw of String(rawEntry ?? '').split(',')) {
      const key = normalizeKey(raw);
      // `relax=none` (or body ['none']) means relax nothing.
      if (!key || key === 'none') continue;
      const canonical = RELAX_ALIASES[key];
      if (canonical) {
        if (!applied.includes(canonical)) applied.push(canonical);
        continue;
      }
      // A named diet ("vegan", "gluten-free", ...) is dietary, however
      // it is spelled; hardDietaryTerms knows the spellings.
      const isDiet =
        SAFETY_KEYS.has(key) || hardDietaryTerms([key, key.replace(/-/g, ' ')]).size > 0;
      if (!ignored.some((entry) => normalizeKey(entry.key) === key)) {
        ignored.push({
          key: String(raw).trim(),
          reason: isDiet
            ? 'Allergies and dietary rules are never relaxed.'
            : 'This preference cannot be relaxed in search.',
        });
      }
    }
  }
  return { applied, ignored };
}

/**
 * Parse the query-string form the client sends:
 * `?relax=time,cuisine`, `?relax=none`, or repeated `?relax=time`.
 * Returns undefined when the parameter is absent (body form then
 * decides), otherwise the list — `none` alone yields an empty list,
 * which is an explicit "relax nothing", not an absence.
 */
export function parseRelaxQuery(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  const parts = (Array.isArray(value) ? value : [value])
    .flatMap((entry) => String(entry).split(','))
    .map((entry) => entry.trim())
    .filter(Boolean);
  return parts.filter((entry) => normalizeKey(entry) !== 'none');
}

export interface SoftSearchConstraints {
  /** Effective total-time ceiling (query intent and/or explicit cap). */
  maxTotalMinutes?: number | null;
  /** True for an exclusive ceiling ("under 20 minutes"): a recipe
   * taking exactly maxTotalMinutes minutes misses it and is labelled
   * a relaxed alternative, never an exact match. */
  maxTotalMinutesExclusive?: boolean;
  cuisine?: string;
  difficulty?: string;
  tag?: string;
  /** Ingredient groups named in the search words (any-of groups).
   * Mandatory unless 'main-ingredient' is in the relax list. */
  requiredIngredients?: string[][];
}

export interface RelaxedConstraint {
  key: RelaxableKey;
  /** Plain-English label for the UI. */
  label: string;
  /** 1 = just missed, more = worse (time overage ratio). */
  degree: number;
}

export interface SoftConstraintEvaluation {
  /** Preferences this recipe misses; only relaxable keys appear. */
  relaxed: RelaxedConstraint[];
  /** Degree-weighted cost; 0 means every soft preference is met. */
  violation: number;
}

export interface SoftConstraintRecipe {
  title?: string;
  ingredients?: Array<string | { name: string }>;
  cuisine?: string;
  difficulty?: string;
  tags?: string[];
  prepTime?: number | null;
  cookTime?: number | null;
  totalTime?: number | null;
}

const PENALTY: Record<RelaxableKey, number> = {
  tag: 6,
  difficulty: 6,
  cuisine: 12,
  time: 24,
  // The named main ingredient is kept longest: it is the dish the
  // user asked for, relaxed only on their explicit choice.
  'main-ingredient': 30,
};

function totalMinutes(recipe: SoftConstraintRecipe): number {
  return (recipe.prepTime ?? 0) + (recipe.cookTime ?? 0) || (recipe.totalTime ?? 0);
}

/**
 * Which soft preferences a recipe misses, labelled. This only
 * *describes* misses; the caller decides whether a miss screens the
 * recipe out (key not in `relax`) or is offered as a labelled
 * alternative (key in `relax`).
 */
export function evaluateSoftConstraints(
  recipe: SoftConstraintRecipe,
  constraints: SoftSearchConstraints
): SoftConstraintEvaluation {
  const relaxed: RelaxedConstraint[] = [];
  const add = (key: RelaxableKey, label: string, degree: number) => {
    relaxed.push({ key, label, degree: Math.round(degree * 100) / 100 });
  };

  if (constraints.tag) {
    const wanted = constraints.tag.trim().toLowerCase();
    const has = (recipe.tags ?? []).some((t) => t.trim().toLowerCase() === wanted);
    if (!has) add('tag', `Not tagged “${constraints.tag}”`, 1);
  }
  if (constraints.difficulty) {
    const wanted = constraints.difficulty.trim().toLowerCase();
    const actual = (recipe.difficulty ?? '').trim().toLowerCase();
    if (actual !== wanted) {
      const levels = ['easy', 'medium', 'hard'];
      const distance =
        levels.includes(actual) && levels.includes(wanted)
          ? Math.abs(levels.indexOf(actual) - levels.indexOf(wanted))
          : 1;
      add(
        'difficulty',
        actual
          ? `${actual[0]!.toUpperCase()}${actual.slice(1)} difficulty, not ${wanted}`
          : `Not ${wanted} difficulty`,
        distance
      );
    }
  }
  if (constraints.cuisine) {
    const wanted = constraints.cuisine.trim().toLowerCase();
    if ((recipe.cuisine ?? '').trim().toLowerCase() !== wanted) {
      add('cuisine', `Not ${constraints.cuisine} cuisine`, 1);
    }
  }
  const cap = constraints.maxTotalMinutes;
  const exclusive = constraints.maxTotalMinutesExclusive ?? false;
  if (cap != null && !withinMaxTotalMinutes(recipe, cap, exclusive)) {
    const total = totalMinutes(recipe);
    add(
      'time',
      total > cap
        ? `Takes about ${total} minutes in total (over your ${cap}-minute limit)`
        : total === cap && exclusive
          ? `Takes about ${total} minutes in total (not under your ${cap}-minute limit)`
          : `May take longer than ${cap} minutes in total`,
      total >= cap && cap > 0 ? total / cap : 1
    );
  }

  const required = constraints.requiredIngredients ?? [];
  if (required.length) {
    const names = [
      recipe.title ?? '',
      ...(recipe.ingredients ?? []).map((i) => (typeof i === 'string' ? i : i.name)),
      ...(recipe.tags ?? []),
    ];
    const missing = required.filter((group) => !hasRequiredIngredients(names, [group]));
    if (missing.length) {
      add(
        'main-ingredient',
        `Does not have ${missing.map((group) => group[0]).join(' or ')}`,
        missing.length
      );
    }
  }

  const violation = relaxed.reduce((sum, entry) => sum + PENALTY[entry.key] * entry.degree, 0);
  return { relaxed, violation: Math.round(violation * 100) / 100 };
}

/**
 * True when every soft preference the recipe misses is one the caller
 * allowed to relax. Safety constraints are screened separately and
 * are never part of this check.
 */
/** Plain-English essential asks every returned recipe keeps. */
export function keptLabels(input: {
  allergies?: string[];
  dietaryPreferences?: string[];
  requiredIngredients?: string[][];
}): string[] {
  const hardPrefs: string[] = [];
  for (const pref of hardDietaryTerms(input.dietaryPreferences ?? []).keys()) {
    if (!hardPrefs.some((seen) => seen.toLowerCase() === pref.toLowerCase())) {
      hardPrefs.push(pref);
    }
  }
  return [
    ...(input.requiredIngredients ?? []).map((group) => `Has ${group[0]}`),
    ...hardPrefs.map((pref) => `Keeps ${pref}`),
    ...((input.allergies ?? []).length ? ['Avoids your saved allergies'] : []),
  ];
}

export function missesOnlyRelaxed(
  evaluation: SoftConstraintEvaluation,
  applied: RelaxableKey[]
): boolean {
  return evaluation.relaxed.every((entry) => applied.includes(entry.key));
}
