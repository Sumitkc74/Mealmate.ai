/**
 * Fixed demo questions for guests in the AI assistant.
 *
 * These answers are written ahead of time and shown as-is. Tapping one
 * makes no network or AI call, so guests use no Gemini quota and cannot
 * ask free-form questions. Real, personal answers need an account.
 */
export interface GuestAiDemoPrompt {
  id: string;
  question: string;
  answer: string;
}

export const GUEST_AI_DEMO_PROMPTS: readonly GuestAiDemoPrompt[] = [
  {
    id: 'pantry-dinner',
    question: 'What dinner can I make from my pantry?',
    answer:
      'Example: if your pantry has rice, eggs, frozen peas, and soy sauce, make egg fried rice in about 15 minutes. Signed in, the assistant would check your real pantry and suggest a dinner from what you actually have.',
  },
  {
    id: 'ingredient-swap',
    question: 'What can I use instead of buttermilk?',
    answer:
      'Example: stir 1 tablespoon of lemon juice or vinegar into 1 cup of milk and wait 5 minutes. Signed in, the assistant can suggest swaps for your recipe and update your plan for you.',
  },
  {
    id: 'week-plan',
    question: 'How would you plan my week?',
    answer:
      'Example: pick two easy weeknight dinners, one bigger weekend meal, and plan leftovers for a lunch so food is not wasted. Signed in, the assistant can fill your real week around your tastes, allergies, and pantry.',
  },
  {
    id: 'grocery-tip',
    question: 'How can I waste less on groceries?',
    answer:
      'Example: check your pantry before you shop, and plan one meal that uses up food that will expire soon. Signed in, MealMate builds your grocery list from your plan and leaves out what you already have.',
  },
];
