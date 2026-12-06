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
  /** Last stored gatekeeper result; null for legacy recipes. */
  verification: {
    score: number;
    verdict: 'verified' | 'needs_review' | 'rejected';
    summary: string;
    issues: Array<{
      severity: 'error' | 'warning' | 'info';
      category: string;
      message: string;
      field?: string;
    }>;
    aiUnavailable: boolean;
    /** ISO date string. */
    checkedAt: string;
  } | null;
  /** ISO date string. */
  createdAt: string;
  /** Optimistic-concurrency version; sent as If-Match on approve. */
  version?: number;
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
    mutationFn: async (input: string | { id: string; version?: number }) => {
      const recipeId = typeof input === 'string' ? input : input.id;
      const version = typeof input === 'string' ? undefined : input.version;
      const { data } =
        version !== undefined
          ? await api.post<{ message: string }>(
              `/admin/review-queue/${recipeId}/approve`,
              undefined,
              { headers: { 'If-Match': String(version) } }
            )
          : await api.post<{ message: string }>(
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

/** One recipe still waiting for its AI check. */
export interface ReverifyPendingItem {
  id: string;
  title: string;
  slug: string;
  /** ISO date string. */
  createdAt: string;
}

/** The outcome of the most recent re-verify run. */
export interface ReverifyLastRun {
  /** ISO date string. */
  ranAt: string;
  checked: number;
  cleared: number;
  stillPending: number;
  failed: number;
}

export interface ReverifyStatus {
  /** Total recipes waiting for their AI check (the list is capped). */
  pendingCount: number;
  pending: ReverifyPendingItem[];
  /** Null before any run has been recorded. */
  lastRun: ReverifyLastRun | null;
}

/** Result of one manual re-verify run. */
export interface ReverifyRunResult {
  checked: number;
  cleared: number;
  stillPending: number;
  failed: number;
}

export const REVERIFY_STATUS_QUERY_KEY = ['admin', 'reverify-status'];

/** Re-verify status: pending AI checks + the last recorded run (admin only). */
export function useReverifyStatus() {
  return useQuery({
    queryKey: REVERIFY_STATUS_QUERY_KEY,
    queryFn: async (): Promise<ReverifyStatus> => {
      const { data } = await api.get<{ status: ReverifyStatus }>(
        '/admin/reverify-status'
      );
      return data.status;
    },
    retry: false,
    staleTime: 60_000,
  });
}

/**
 * Run re-verification now (admin only). Refetches the status and the
 * review queue: cleared recipes leave both.
 */
export function useRunReverifyPending() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const { data } = await api.post<ReverifyRunResult>(
        '/recipes/reverify-pending'
      );
      return data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: REVERIFY_STATUS_QUERY_KEY,
      });
      void queryClient.invalidateQueries({
        queryKey: REVIEW_QUEUE_QUERY_KEY,
      });
    },
  });
}
