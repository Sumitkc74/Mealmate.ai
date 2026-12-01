import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** One recipe awaiting admin review. */
export interface ReviewQueueItem {
  id: string;
  title: string;
  slug: string;
  /** Null when the recipe has no recorded submitter. */
  submitter: { name: string; email: string | null } | null;
  /** Always 'needs_review' — membership in the queue implies it. */
  verdict: 'needs_review';
  /** Which stored fact queued the recipe. */
  reason: 'ai-unavailable' | 'needs-review';
  aiReviewPending: boolean;
  /** ISO date string. */
  createdAt: string;
}

export const REVIEW_QUEUE_QUERY_KEY = ['admin', 'review-queue'];

/** The review queue, newest first (admin only). */
export function useReviewQueue() {
  return useQuery({
    queryKey: REVIEW_QUEUE_QUERY_KEY,
    queryFn: async (): Promise<ReviewQueueItem[]> => {
      const { data } = await api.get<{ items: ReviewQueueItem[] }>(
        '/admin/review-queue'
      );
      return data.items;
    },
    retry: false,
    staleTime: 60_000,
  });
}

/**
 * Approve a queued recipe (admin only). No AI re-verification runs —
 * approval is the admin's judgment. Refetches the queue: the row
 * disappears.
 */
export function useApproveReviewQueueItem() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (recipeId: string) => {
      const { data } = await api.post<{ message: string }>(
        `/admin/review-queue/${recipeId}/approve`
      );
      return data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: REVIEW_QUEUE_QUERY_KEY,
      });
    },
  });
}
