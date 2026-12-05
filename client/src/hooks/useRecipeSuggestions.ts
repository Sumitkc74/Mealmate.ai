import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';

/** One recipe suggestion, as the admin list shows it. */
export interface RecipeSuggestionItem {
  id: string;
  status: string;
  /** ISO date string. */
  createdAt: string;
  updatedAt: string;
  /** Null when the target recipe has since been deleted. */
  targetRecipe: { _id: string; title: string; slug: string } | null;
  targetDeleted: boolean;
  /** True when the target changed after the suggestion was made. */
  stale?: boolean;
  /** Null when the suggesting account has since been deleted. */
  suggestedBy: { email: string; name: string } | null;
  /** The submitted recipe, exactly as the user sent it. */
  suggestion: {
    title: string;
    description?: string;
    ingredients: Array<{ name: string; quantity?: number; unit?: string }>;
    instructions: string[];
    cuisine?: string;
    tags: string[];
    prepTime: number;
    cookTime: number;
    servings: number;
    nutrition?: Record<string, number | undefined>;
    imageUrl?: string;
    difficulty: 'easy' | 'medium' | 'hard';
  };
}

/** The three suggestion statuses, plus "all" for the unfiltered list. */
export const RECIPE_SUGGESTION_STATUSES = [
  'pending',
  'applied',
  'discarded',
] as const;

export const RECIPE_SUGGESTIONS_QUERY_KEY = ['admin', 'recipe-suggestions'];

/** All recipe suggestions, newest first (admin only). The query only
 * runs for the admin account — the page's role guard renders first for
 * everyone else, so there is no point firing a request that 403s. */
export function useRecipeSuggestions(status?: string) {
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin');
  return useQuery({
    queryKey: [...RECIPE_SUGGESTIONS_QUERY_KEY, status ?? 'all'],
    queryFn: async (): Promise<RecipeSuggestionItem[]> => {
      const { data } = await api.get<{ suggestions: RecipeSuggestionItem[] }>(
        status
          ? `/admin/recipe-suggestions?status=${status}`
          : '/admin/recipe-suggestions'
      );
      return data.suggestions;
    },
    enabled: Boolean(isAdmin),
    retry: false,
    staleTime: 60_000,
  });
}

/** Apply a pending suggestion onto its target recipe (admin only).
 * Refetches the list: the suggestion moves out of pending, and the
 * notice confirms the target was updated. */
export function useApplyRecipeSuggestion() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (suggestionId: string) => {
      const { data } = await api.post<{
        suggestion: { id: string; status: string };
        recipe: { _id: string; title: string; slug: string };
      }>(`/admin/recipe-suggestions/${suggestionId}/apply`, {});
      return data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: RECIPE_SUGGESTIONS_QUERY_KEY,
      });
    },
  });
}

/** Discard a pending suggestion (admin only). Refetches the list: the
 * suggestion moves out of pending, and the notice confirms it. */
export function useDiscardRecipeSuggestion() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (suggestionId: string) => {
      const { data } = await api.post<{
        suggestion: { id: string; status: string };
      }>(`/admin/recipe-suggestions/${suggestionId}/discard`, {});
      return data.suggestion;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: RECIPE_SUGGESTIONS_QUERY_KEY,
      });
    },
  });
}
