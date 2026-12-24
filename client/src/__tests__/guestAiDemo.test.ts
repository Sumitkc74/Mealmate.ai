import { describe, it, expect, beforeEach } from 'vitest';
import {
  GUEST_AI_DEMO_PROMPTS,
  GUEST_DEMO_DAILY_LIMIT,
  answerGuestDemoQuestion,
  consumeGuestDemoUse,
  guestDemoUsage,
  rankRecipesByTfidf,
} from '@/lib/guestAiDemo';
import type { Recipe } from '@/types';

function recipe(partial: Partial<Recipe> & Pick<Recipe, 'id' | 'title'>): Recipe {
  return {
    slug: partial.id,
    ingredients: [],
    instructions: [],
    prepTime: 10,
    cookTime: 10,
    servings: 2,
    tags: [],
    difficulty: 'easy',
    ...partial,
  };
}

const library: Recipe[] = [
  recipe({
    id: 'fried-rice',
    title: 'Egg Fried Rice',
    cuisine: 'Chinese',
    tags: ['dinner'],
    totalTime: 20,
    ingredients: [
      { name: 'rice' },
      { name: 'egg' },
      { name: 'peas' },
      { name: 'soy sauce' },
    ],
  }),
  recipe({
    id: 'beef-stew',
    title: 'Slow Beef Stew',
    cuisine: 'French',
    tags: ['dinner'],
    totalTime: 180,
    ingredients: [{ name: 'beef' }, { name: 'potato' }, { name: 'carrot' }],
  }),
  recipe({
    id: 'veg-curry',
    title: 'Quick Vegetable Curry',
    cuisine: 'Indian',
    tags: ['vegetarian', 'dinner'],
    totalTime: 25,
    ingredients: [
      { name: 'cauliflower' },
      { name: 'chickpeas' },
      { name: 'coconut milk' },
      { name: 'curry powder' },
    ],
  }),
  recipe({
    id: 'pasta',
    title: 'Tomato Pasta',
    cuisine: 'Italian',
    tags: ['vegetarian', 'dinner'],
    totalTime: 20,
    ingredients: [{ name: 'pasta' }, { name: 'tomato' }, { name: 'basil' }],
  }),
  recipe({
    id: 'peanut-noodles',
    title: 'Peanut Rice Noodles',
    cuisine: 'Thai',
    tags: ['dinner'],
    totalTime: 15,
    ingredients: [{ name: 'rice noodles' }, { name: 'peanut butter' }, { name: 'egg' }],
  }),
];

const prompt = (id: string) => {
  const found = GUEST_AI_DEMO_PROMPTS.find((p) => p.id === id);
  if (!found) throw new Error(`missing prompt ${id}`);
  return found;
};

const noContext = { pantryIngredients: [], allergies: [], dietaryPreferences: [] };

describe('guest AI demo TF-IDF recommender', () => {
  it('ranks the recipe matching the query terms first', () => {
    const ranked = rankRecipesByTfidf(library, ['rice', 'egg']);
    expect(ranked[0]?.recipe.id).toBe('fried-rice');
    expect(ranked[0]?.score).toBeGreaterThan(0);
    expect(ranked[0]?.matchedTerms).toEqual(expect.arrayContaining(['rice', 'egg']));
  });

  it('answers the pantry question from the guest pantry, live', () => {
    const answer = answerGuestDemoQuestion(prompt('pantry-dinner'), library, {
      ...noContext,
      pantryIngredients: ['rice', 'egg', 'peas'],
    });
    expect(answer.picks[0]?.recipe.id).toBe('fried-rice');
    expect(answer.intro).toMatch(/your saved pantry/i);
    expect(answer.rankedCount).toBe(library.length);
  });

  it('labels example ingredients when the pantry is empty', () => {
    const answer = answerGuestDemoQuestion(prompt('pantry-dinner'), library, noContext);
    expect(answer.intro).toMatch(/pantry is empty/i);
    expect(answer.intro).toMatch(/example ingredients/i);
    expect(answer.picks.length).toBeGreaterThan(0);
  });

  it('never suggests a recipe conflicting with saved allergies', () => {
    const answer = answerGuestDemoQuestion(prompt('rice-eggs'), library, {
      ...noContext,
      allergies: ['peanuts'],
    });
    expect(answer.picks.map((p) => p.recipe.id)).not.toContain('peanut-noodles');
    expect(answer.rankedCount).toBe(library.length - 1);
  });

  it('quick vegetarian excludes meat and favours fast recipes', () => {
    const answer = answerGuestDemoQuestion(prompt('quick-vegetarian'), library, noContext);
    const ids = answer.picks.map((p) => p.recipe.id);
    expect(ids).not.toContain('beef-stew');
    expect(ids).not.toContain('fried-rice'); // no vegetarian signal, slower rank
    for (const pick of answer.picks) {
      expect(pick.recipe.totalTime ?? 999).toBeLessThanOrEqual(30);
    }
  });

  it('week pick returns three varied dinners', () => {
    const answer = answerGuestDemoQuestion(prompt('week-plan'), library, noContext);
    expect(answer.picks).toHaveLength(3);
    expect(new Set(answer.picks.map((p) => p.recipe.id)).size).toBe(3);
  });

  it('returns no picks rather than inventing one when nothing matches', () => {
    const answer = answerGuestDemoQuestion(prompt('rice-eggs'), [], noContext);
    expect(answer.picks).toEqual([]);
    expect(answer.rankedCount).toBe(0);
  });
});

describe('guest AI demo daily rate cap', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('allows the daily limit, then blocks without consuming more', () => {
    const now = new Date(2026, 11, 24, 10, 0);
    expect(guestDemoUsage(now).remaining).toBe(GUEST_DEMO_DAILY_LIMIT);
    for (let i = 0; i < GUEST_DEMO_DAILY_LIMIT; i += 1) {
      expect(consumeGuestDemoUse(now).allowed).toBe(true);
    }
    const blocked = consumeGuestDemoUse(now);
    expect(blocked.allowed).toBe(false);
    expect(blocked.used).toBe(GUEST_DEMO_DAILY_LIMIT);
    expect(blocked.remaining).toBe(0);
  });

  it('resets on a new local day', () => {
    const day1 = new Date(2026, 11, 24, 23, 59);
    for (let i = 0; i < GUEST_DEMO_DAILY_LIMIT; i += 1) consumeGuestDemoUse(day1);
    expect(guestDemoUsage(day1).remaining).toBe(0);
    const day2 = new Date(2026, 11, 25, 0, 1);
    expect(guestDemoUsage(day2).remaining).toBe(GUEST_DEMO_DAILY_LIMIT);
    expect(consumeGuestDemoUse(day2).allowed).toBe(true);
  });
});
