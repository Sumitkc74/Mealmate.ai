import type { Recipe } from '@/types';

/** Plain notice for an archived / deletion-scheduled recipe, or null. */
export function recipeLifecycleNotice(
  recipe: Pick<Recipe, 'archivedAt' | 'deletionScheduledAt'>
): string | null {
  if (recipe.deletionScheduledAt) {
    const date = new Date(recipe.deletionScheduledAt).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
    return `This recipe will be deleted on ${date}.`;
  }
  if (recipe.archivedAt) return 'Archived — hidden from the library.';
  return null;
}
