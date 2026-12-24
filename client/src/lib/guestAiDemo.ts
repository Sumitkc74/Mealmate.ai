import { findAllergyConflict } from './allergens';
import { findDietaryConflict } from './dietary';
import type { Recipe } from '@/types';

/**
 * Limited functional AI demo for guests.
 *
 * The questions are fixed (no free-form guest chat), but the answers are
 * computed live in this browser: a small TF-IDF recommender ranks the
 * real recipes fetched from the public recipe list against each fixed
 * question — and, for the pantry question, against the guest's own
 * local pantry. No Gemini (or any hosted AI model) is called, so the
 * demo uses no AI quota. Answers are capped per browser per day
 * (see {@link consumeGuestDemoUse}); the recipe list itself is fetched
 * once and reused for every question in the session.
 */

export type GuestAiDemoKind = 'pantry' | 'quick-vegetarian' | 'rice-eggs' | 'week';

export interface GuestAiDemoPrompt {
  id: string;
  question: string;
  kind: GuestAiDemoKind;
}

export const GUEST_AI_DEMO_PROMPTS: readonly GuestAiDemoPrompt[] = [
  {
    id: 'pantry-dinner',
    question: 'What dinner can I make from my pantry?',
    kind: 'pantry',
  },
  {
    id: 'quick-vegetarian',
    question: 'Show me a quick vegetarian dinner',
    kind: 'quick-vegetarian',
  },
  {
    id: 'rice-eggs',
    question: 'What can I cook with rice and eggs?',
    kind: 'rice-eggs',
  },
  {
    id: 'week-plan',
    question: 'Pick three dinners for my week',
    kind: 'week',
  },
];

// ---------------------------------------------------------------------------
// Guest rate cap (per browser, per local day)
// ---------------------------------------------------------------------------

/** Demo answers allowed per browser per day. */
export const GUEST_DEMO_DAILY_LIMIT = 10;

export const GUEST_DEMO_USAGE_STORAGE_KEY = 'mealmate.guestAiDemoUsage.v1';

export interface GuestDemoUsage {
  /** Local date `YYYY-MM-DD` the count belongs to. */
  day: string;
  used: number;
  remaining: number;
  limit: number;
}

function localDay(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

// Session fallback when localStorage is unavailable (private mode): the
// cap still applies for this visit instead of silently becoming unlimited.
let memoryUsage: { day: string; used: number } | null = null;

function readUsage(now: Date): { day: string; used: number } {
  const day = localDay(now);
  try {
    const raw = localStorage.getItem(GUEST_DEMO_USAGE_STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (
        parsed &&
        typeof parsed === 'object' &&
        (parsed as { day?: unknown }).day === day &&
        typeof (parsed as { used?: unknown }).used === 'number' &&
        Number.isFinite((parsed as { used: number }).used) &&
        (parsed as { used: number }).used >= 0
      ) {
        return { day, used: Math.floor((parsed as { used: number }).used) };
      }
    }
  } catch {
    if (memoryUsage?.day === day) return memoryUsage;
  }
  return { day, used: 0 };
}

function writeUsage(usage: { day: string; used: number }): void {
  memoryUsage = usage;
  try {
    localStorage.setItem(GUEST_DEMO_USAGE_STORAGE_KEY, JSON.stringify(usage));
  } catch {
    // Storage unavailable — the in-memory count above still caps this visit.
  }
}

/** Today's demo usage without consuming an answer. */
export function guestDemoUsage(now: Date = new Date()): GuestDemoUsage {
  const { day, used } = readUsage(now);
  return {
    day,
    used,
    remaining: Math.max(0, GUEST_DEMO_DAILY_LIMIT - used),
    limit: GUEST_DEMO_DAILY_LIMIT,
  };
}

/**
 * Consume one demo answer. Returns `allowed: false` (and consumes
 * nothing) once today's cap is reached.
 */
export function consumeGuestDemoUse(
  now: Date = new Date()
): GuestDemoUsage & { allowed: boolean } {
  const current = readUsage(now);
  if (current.used >= GUEST_DEMO_DAILY_LIMIT) {
    return { ...guestDemoUsage(now), allowed: false };
  }
  writeUsage({ day: current.day, used: current.used + 1 });
  return { ...guestDemoUsage(now), allowed: true };
}

// ---------------------------------------------------------------------------
// Local TF-IDF recommender over real recipes
// ---------------------------------------------------------------------------

export interface GuestDemoPick {
  recipe: Recipe;
  /** TF-IDF cosine similarity to the question, 0–1. */
  score: number;
  /** Query terms this recipe actually matched, for the "why" line. */
  matchedTerms: string[];
}

export interface GuestDemoAnswer {
  promptId: string;
  /** One plain sentence saying what the ranking was based on. */
  intro: string;
  picks: GuestDemoPick[];
  /** How many real recipes were ranked (after allergy/diet screening). */
  rankedCount: number;
}

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'at', 'be', 'by', 'can', 'cook', 'dinner',
  'for', 'from', 'i', 'in', 'is', 'it', 'make', 'me', 'my', 'of', 'on',
  'or', 'show', 'the', 'to', 'what', 'with', 'you', 'your',
]);

/** Light plural stemming so "eggs" matches "egg" and "peas" matches "pea". */
function stem(token: string): string {
  if (token.length > 4 && token.endsWith('ies')) return `${token.slice(0, -3)}y`;
  if (token.length > 3 && token.endsWith('oes')) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith('es') && !token.endsWith('ss')) {
    return token.slice(0, -2);
  }
  if (token.length > 2 && token.endsWith('s') && !token.endsWith('ss')) {
    return token.slice(0, -1);
  }
  return token;
}

export function tokenizeGuestDemoText(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map(stem);
}

/** Weighted term counts for one recipe: title and ingredients count most. */
function recipeTermCounts(recipe: Recipe): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (text: string | undefined, weight: number) => {
    if (!text) return;
    for (const token of tokenizeGuestDemoText(text)) {
      counts.set(token, (counts.get(token) ?? 0) + weight);
    }
  };
  add(recipe.title, 3);
  add(recipe.cuisine, 2);
  for (const tag of recipe.tags ?? []) add(tag, 2);
  for (const ingredient of recipe.ingredients ?? []) add(ingredient.name, 2);
  add(recipe.description, 1);
  return counts;
}

interface RankedRecipe extends GuestDemoPick {
  termCounts: Map<string, number>;
}

/**
 * Rank recipes against query terms with TF-IDF cosine similarity.
 * Exported for tests; the demo answer builder is the normal entry point.
 */
export function rankRecipesByTfidf(
  recipes: Recipe[],
  queryTerms: string[]
): GuestDemoPick[] {
  const docs = recipes.map((recipe) => ({
    recipe,
    termCounts: recipeTermCounts(recipe),
  }));
  const queryTokens = [...new Set(queryTerms.flatMap(tokenizeGuestDemoText))];
  if (docs.length === 0 || queryTokens.length === 0) return [];

  const docFrequency = new Map<string, number>();
  for (const doc of docs) {
    for (const term of doc.termCounts.keys()) {
      docFrequency.set(term, (docFrequency.get(term) ?? 0) + 1);
    }
  }
  const idf = (term: string) =>
    Math.log((1 + docs.length) / (1 + (docFrequency.get(term) ?? 0))) + 1;

  const queryVector = new Map(queryTokens.map((t) => [t, idf(t)]));
  const queryNorm = Math.sqrt(
    [...queryVector.values()].reduce((sum, v) => sum + v * v, 0)
  );
  if (queryNorm === 0) return [];

  const ranked: RankedRecipe[] = docs.map((doc) => {
    let dot = 0;
    let docNormSq = 0;
    const matchedTerms: string[] = [];
    for (const [term, count] of doc.termCounts) {
      const weight = (1 + Math.log(count)) * idf(term);
      docNormSq += weight * weight;
      const queryWeight = queryVector.get(term);
      if (queryWeight != null) {
        dot += weight * queryWeight;
        matchedTerms.push(term);
      }
    }
    const score =
      docNormSq > 0 ? dot / (Math.sqrt(docNormSq) * queryNorm) : 0;
    return { recipe: doc.recipe, score, matchedTerms, termCounts: doc.termCounts };
  });

  return ranked
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.recipe.title.localeCompare(b.recipe.title))
    .map(({ recipe, score, matchedTerms }) => ({ recipe, score, matchedTerms }));
}

/**
 * Greedy diversity pick (maximal-marginal-relevance style): after the
 * first pick, recipes sharing a cuisine or tags with an earlier pick are
 * penalised, so a "week" answer is not three near-identical dishes.
 */
function pickDiverse(ranked: GuestDemoPick[], count: number): GuestDemoPick[] {
  const remaining = [...ranked];
  const picks: GuestDemoPick[] = [];
  while (picks.length < count && remaining.length > 0) {
    let bestIndex = 0;
    let bestValue = -Infinity;
    remaining.forEach((candidate, index) => {
      let overlap = 0;
      for (const pick of picks) {
        if (
          candidate.recipe.cuisine &&
          candidate.recipe.cuisine === pick.recipe.cuisine
        ) {
          overlap += 0.5;
        }
        const pickTags = new Set(pick.recipe.tags ?? []);
        for (const tag of candidate.recipe.tags ?? []) {
          if (pickTags.has(tag)) overlap += 0.25;
        }
      }
      const value = candidate.score - 0.05 * overlap;
      if (value > bestValue) {
        bestValue = value;
        bestIndex = index;
      }
    });
    picks.push(remaining.splice(bestIndex, 1)[0]!);
  }
  return picks;
}

const EXAMPLE_PANTRY = ['rice', 'egg', 'peas', 'soy sauce'];

export interface GuestDemoContext {
  /** Guest's local pantry ingredient names (empty when none saved). */
  pantryIngredients: string[];
  /** Guest's saved allergies — hard exclusion, same as everywhere else. */
  allergies: string[];
  /** Guest's saved dietary preferences — hard diets are excluded too. */
  dietaryPreferences: string[];
}

/**
 * Answer one fixed demo question from real recipes. Pure and local:
 * the caller fetches the public recipe list once and passes it in.
 */
export function answerGuestDemoQuestion(
  prompt: GuestAiDemoPrompt,
  recipes: Recipe[],
  context: GuestDemoContext
): GuestDemoAnswer {
  // One entry per recipe, screened against saved allergies and hard
  // dietary constraints before ranking — a demo pick must never suggest
  // a recipe the rest of the app would have excluded.
  const seen = new Set<string>();
  const eligible = recipes.filter((recipe) => {
    if (!recipe?.id || seen.has(recipe.id)) return false;
    seen.add(recipe.id);
    const ingredientNames = (recipe.ingredients ?? []).map((i) => i.name);
    if (findAllergyConflict(ingredientNames, context.allergies)) return false;
    if (findDietaryConflict(ingredientNames, context.dietaryPreferences)) {
      return false;
    }
    return true;
  });

  const pantry = context.pantryIngredients.map((p) => p.trim()).filter(Boolean);
  let queryTerms: string[];
  let intro: string;
  let candidates = eligible;

  switch (prompt.kind) {
    case 'pantry':
      if (pantry.length > 0) {
        queryTerms = pantry;
        intro = `Ranked real recipes against your saved pantry (${pantry.slice(0, 6).join(', ')}${pantry.length > 6 ? ', …' : ''}).`;
      } else {
        queryTerms = EXAMPLE_PANTRY;
        intro =
          'Your pantry is empty, so this used example ingredients (rice, egg, peas, soy sauce). Add pantry items and ask again for picks from what you have.';
      }
      break;
    case 'quick-vegetarian': {
      // Vegetarian is a hard filter here, not just a ranking hint.
      candidates = eligible.filter(
        (recipe) =>
          !findDietaryConflict(
            (recipe.ingredients ?? []).map((i) => i.name),
            ['vegetarian']
          )
      );
      queryTerms = ['vegetarian', 'vegetable', 'quick', 'easy'];
      intro =
        'Ranked real vegetarian recipes, favouring ones that take 30 minutes or less.';
      break;
    }
    case 'rice-eggs':
      queryTerms = ['rice', 'egg'];
      intro = 'Ranked real recipes that use rice and eggs.';
      break;
    case 'week':
      queryTerms =
        pantry.length > 0
          ? [...pantry, 'easy', 'dinner']
          : ['easy', 'dinner', 'vegetable', 'rice', 'pasta', 'chicken'];
      intro =
        pantry.length > 0
          ? 'Picked three varied dinners, ranked against your saved pantry.'
          : 'Picked three varied dinners from the real recipe list.';
      break;
  }

  let ranked = rankRecipesByTfidf(candidates, queryTerms);
  if (prompt.kind === 'quick-vegetarian') {
    // "Quick" is part of the question: boost ≤30-minute recipes, and
    // only fall back to slower ones when too few quick ones matched.
    const totalMinutes = (r: Recipe) =>
      r.totalTime ?? (r.prepTime ?? 0) + (r.cookTime ?? 0);
    const quick = ranked.filter((r) => totalMinutes(r.recipe) <= 30);
    if (quick.length >= 3) ranked = quick;
    else {
      ranked = [...ranked].sort(
        (a, b) =>
          Number(totalMinutes(b.recipe) <= 30) -
            Number(totalMinutes(a.recipe) <= 30) || b.score - a.score
      );
    }
  }

  const picks =
    prompt.kind === 'week' ? pickDiverse(ranked, 3) : ranked.slice(0, 3);

  return { promptId: prompt.id, intro, picks, rankedCount: candidates.length };
}
